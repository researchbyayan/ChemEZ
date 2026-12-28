import asyncio
import json

import httpx
import pytest
from httpx import ASGITransport, AsyncClient

from chemez import cloud_history
from chemez.cloud_history import CloudHistory, KEY_PATH
from chemez.storage import Credentials

SUBJECT = '11111111-2222-3333-4444-555555555555'
PUBLIK = 'compatible:https://publikhq.com/api/v1'


@pytest.fixture(autouse=True)
def plain_environment(monkeypatch):
    monkeypatch.delenv('CHEMEZ_SESSION_ONLY', raising=False)
    monkeypatch.delenv('CHEMEZ_CREDENTIALS_FILE', raising=False)


class Backup:
    """In-memory stand-in for the account's key backup and chat history."""
    def __init__(self):
        self.keys, self.chats, self.requests, self.fail = {}, {}, [], None

    async def __call__(self, request):
        if request.url.path.endswith('/' + KEY_PATH):
            if request.method == 'PUT':
                body = json.loads(request.content)
                self.requests.append(('PUT', body['name'], body['secret']))
            else:
                self.requests.append((request.method, request.url.params.get('name')))
            if self.fail and (response := self.fail(request)):
                return response
            if request.method == 'GET':
                return httpx.Response(200, json=self.keys)
            if request.method == 'PUT':
                self.keys[body['name']] = body['secret']
            else:
                self.keys.pop(request.url.params['name'], None)
            return httpx.Response(204)
        cid = request.url.params.get('id')
        if request.method == 'GET' and not cid:
            return httpx.Response(200, json=[])
        if request.method == 'PUT':
            self.chats[cid] = request.content
            return httpx.Response(204, headers={'ETag': '"1"'})
        return httpx.Response(204)

    def secrets_sent(self):
        return [request[2] for request in self.requests if request[0] == 'PUT']


class Device:
    def __init__(self, folder, backup, vault=None):
        self.marks = {}
        self.vault = vault if vault is not None else Credentials(folder)
        self.folder, self.backup = folder, backup

    async def start(self):
        self.history = CloudHistory(self.folder, SUBJECT, 'token', self.vault, self.mark)
        self.history.worker.cancel()  # tests sync by hand
        await self.history.client.aclose()
        self.history.client = httpx.AsyncClient(transport=httpx.MockTransport(self.backup))
        return self

    def mark(self, name, present):
        self.marks[name] = present

    def save(self, name, secret):
        self.vault.set(name, secret)
        self.history.key_changed(name)

    def forget(self, name):
        self.vault.delete(name)
        self.history.key_changed(name)

    def queued(self):
        return dict(self.history.db.execute('SELECT name,revision FROM key_queue'))


def run(tmp_path, scenario, devices=1):
    async def main():
        backup = Backup()
        machines = [await Device(tmp_path / str(n), backup).start() for n in range(devices)]
        try:
            await scenario(backup, *machines)
        finally:
            for machine in machines:
                await machine.history.close()
    asyncio.run(main())


KEYS = {
    'gemini:': 'AIza-gemini',
    'openai:': 'sk-openai',
    'anthropic:': 'sk-ant',
    'compatible:https://openrouter.ai/api/v1': 'sk-or',
    'compatible:https://integrate.api.nvidia.com/v1': 'nvapi-1',
    'compatible:https://models.github.ai/inference': 'ghp_1',
    'compatible:https://gateway.example.edu/v1': 'custom-1',
    'vision:openai:': 'sk-vision',
}


def test_saved_keys_are_backed_up_and_restored_on_another_computer(tmp_path):
    async def scenario(backup, a, b):
        for name, secret in KEYS.items():
            a.save(name, secret)
        assert await a.history._sync_keys() == (False, None)
        assert backup.keys == KEYS and a.queued() == {}
        assert await b.history._sync_keys() == (False, None)
        assert {name: b.vault.get(name) for name in KEYS} == KEYS
        assert Credentials(b.folder).get('gemini:') == 'AIza-gemini'  # kept on disk, not only in memory
        assert b.marks == {name: True for name in KEYS}
        assert b.queued() == {} and len(backup.secrets_sent()) == len(KEYS)  # b sends nothing back
    run(tmp_path, scenario, 2)


def test_keys_saved_before_signing_in_are_sent_but_the_backup_wins(tmp_path):
    async def main():
        backup = Backup()
        backup.keys = {'gemini:': 'from-backup'}
        device = Device(tmp_path, backup)
        device.vault.set('gemini:', 'old-local')
        device.vault.set('openai:', 'sk-local')
        await device.start()
        assert device.queued() == {'gemini:': 0, 'openai:': 0}
        await device.history._sync_keys()
        assert device.vault.get('gemini:') == 'from-backup'
        assert backup.keys == {'gemini:': 'from-backup', 'openai:': 'sk-local'}
        assert 'old-local' not in backup.secrets_sent() and device.queued() == {}
        await device.history.close()
        # Restarting does not queue the same keys again.
        await device.start()
        assert device.queued() == {}
        await device.history.close()
    asyncio.run(main())


def test_a_deleted_key_is_removed_everywhere(tmp_path):
    async def scenario(backup, a, b):
        a.save('compatible:https://openrouter.ai/api/v1', 'sk-or')
        await a.history._sync_keys()
        await b.history._sync_keys()
        assert b.vault.get('compatible:https://openrouter.ai/api/v1') == 'sk-or'
        a.forget('compatible:https://openrouter.ai/api/v1')
        await a.history._sync_keys()
        assert backup.keys == {}
        b.history.refresh_keys()
        await b.history._sync_keys()
        assert b.vault.get('compatible:https://openrouter.ai/api/v1') is None
        assert Credentials(b.folder).get('compatible:https://openrouter.ai/api/v1') is None
        assert b.marks['compatible:https://openrouter.ai/api/v1'] is False
    run(tmp_path, scenario, 2)


def test_a_newer_change_here_is_not_overwritten_or_deleted(tmp_path):
    async def scenario(backup, a, b):
        a.save('gemini:', 'first')
        a.save('openai:', 'sk-a')
        await a.history._sync_keys()
        await b.history._sync_keys()
        # Changed on b while offline; meanwhile a changed and removed keys.
        b.save('gemini:', 'newer-on-b')
        b.save('anthropic:', 'sk-ant-b')
        a.save('gemini:', 'second')
        a.forget('openai:')
        await a.history._sync_keys()
        b.history.refresh_keys()
        await b.history._sync_keys()
        assert b.vault.get('gemini:') == 'newer-on-b' and backup.keys['gemini:'] == 'newer-on-b'
        assert b.vault.get('anthropic:') == 'sk-ant-b' and backup.keys['anthropic:'] == 'sk-ant-b'
        assert b.vault.get('openai:') is None  # removed on a and not changed on b
    run(tmp_path, scenario, 2)


def test_key_changed_while_it_uploads_stays_queued(tmp_path):
    async def scenario(backup, a):
        a.save('gemini:', 'one')
        def change(request):
            if request.method == 'PUT' and a.vault.get('gemini:') == 'one':
                a.save('gemini:', 'two')
        backup.fail = change
        await a.history._sync_keys()
        assert a.queued() == {'gemini:': 2}
        await a.history._sync_keys()
        assert backup.keys == {'gemini:': 'two'} and a.queued() == {}
    run(tmp_path, scenario)


def test_publik_keys_are_never_uploaded_or_removed(tmp_path):
    async def scenario(backup, a):
        a.save(PUBLIK, 'pk_live_secret')
        a.save('vision:' + PUBLIK, 'not-pk-but-publik-host')
        a.save('openai:', 'pk_test_looks_like_publik')
        a.save('gemini:', 'AIza-ok')
        await a.history._sync_keys()
        assert backup.keys == {'gemini:': 'AIza-ok'}
        assert not any('pk_' in secret or 'publik' in secret for secret in backup.secrets_sent())
        assert a.queued() == {}
        # Someone else's backup offering a Publik key is ignored, and the local one stays.
        backup.keys[PUBLIK] = 'pk_other'
        a.history.refresh_keys()
        await a.history._sync_keys()
        assert a.vault.get(PUBLIK) == 'pk_live_secret' and a.vault.get('openai:') == 'pk_test_looks_like_publik'
    run(tmp_path, scenario)


def test_publik_keys_present_before_sign_in_are_not_queued(tmp_path):
    async def main():
        device = Device(tmp_path, Backup())
        device.vault.set(PUBLIK, 'pk_live')
        device.vault.set('openai:', 'pk_x')
        await device.start()
        assert device.queued() == {}
        await device.history.close()
    asyncio.run(main())


@pytest.mark.parametrize('variable,value', [('CHEMEZ_SESSION_ONLY', '1'), ('CHEMEZ_CREDENTIALS_FILE', 'other-profile.json')])
def test_session_only_and_borrowed_keys_never_sync(tmp_path, monkeypatch, variable, value):
    monkeypatch.setenv(variable, str(tmp_path / value) if variable == 'CHEMEZ_CREDENTIALS_FILE' else value)
    async def main():
        backup = Backup()
        device = Device(tmp_path / 'device', backup)
        device.vault.set('gemini:', 'AIza-session')
        await device.start()
        assert device.history.sync_keys is False
        device.save('openai:', 'sk-session')
        assert device.queued() == {}
        await device.history._sync_keys_safely()
        assert backup.requests == [] and backup.keys == {}
        await device.history.close()
    asyncio.run(main())


def test_without_a_vault_nothing_about_keys_is_sent(tmp_path):
    async def main():
        backup = Backup()
        history = CloudHistory(tmp_path, SUBJECT, 'token')
        history.worker.cancel()
        await history.client.aclose()
        history.client = httpx.AsyncClient(transport=httpx.MockTransport(backup))
        assert history.sync_keys is False
        history.key_changed('gemini:')
        await history._sync_keys_safely()
        assert backup.requests == []
        await history.close()
    asyncio.run(main())


@pytest.mark.parametrize('status', [404, 503])
def test_missing_key_backup_never_stops_chat_sync(tmp_path, monkeypatch, status):
    async def scenario(backup, a):
        a.save('gemini:', 'AIza')
        cid = a.history.store.create('Chat')
        a.history.store.add(cid, 'user', 'hello')
        backup.fail = lambda request: httpx.Response(status)
        rounds = []
        async def sleep(delay):
            rounds.append(delay)
            if len(rounds) == 2:
                raise asyncio.CancelledError
        monkeypatch.setattr(cloud_history.asyncio, 'sleep', sleep)
        with pytest.raises(asyncio.CancelledError):
            await a.history.sync()
        assert cid in backup.chats and rounds == [3.0, 3.0]  # chats keep their normal pace
        assert a.queued() == {'gemini:': 1} and a.history.keys_retry_at > 0
        # Only one try during the backoff, and nothing sent before the backed-up keys were read.
        assert [r for r in backup.requests] == [('GET', None)]
        backup.fail = None
        a.history.keys_retry_at = 0
        await a.history._sync_keys_safely()
        assert backup.keys == {'gemini:': 'AIza'} and a.queued() == {}
    run(tmp_path, scenario)


def test_a_refused_key_does_not_block_the_others(tmp_path):
    async def scenario(backup, a):
        a.save('gemini:', 'x' * 10)
        a.save('openai:', 'sk-ok')
        backup.fail = lambda request: httpx.Response(413) if request.method == 'PUT' and json.loads(request.content)['name'] == 'gemini:' else None
        assert await a.history._sync_keys() == (False, None)
        assert backup.keys == {'openai:': 'sk-ok'} and a.queued() == {'gemini:': 1}
        await a.history._sync_keys()
        assert [r[1] for r in backup.requests if r[0] == 'PUT'].count('gemini:') == 1
    run(tmp_path, scenario)


def test_signed_out_key_backup_waits_longest(tmp_path):
    async def scenario(backup, a):
        a.save('gemini:', 'AIza')
        backup.fail = lambda request: httpx.Response(401)
        await a.history._sync_keys_safely()
        assert a.history.key_delay == cloud_history.MAX_BACKOFF and a.queued() == {'gemini:': 1}
        backup.fail = lambda request: httpx.Response(429, headers={'Retry-After': '20'})
        a.history.keys_retry_at = 0
        await a.history._sync_keys_safely()
        assert a.history.key_delay == 20.0
    run(tmp_path, scenario)


def test_names_already_backed_up_are_not_sent_again(tmp_path):
    async def main():
        backup = Backup()
        backup.keys = {'gemini:': 'kept'}
        vault = Credentials(None)
        vault.session.update({'gemini:': 'kept', 'openai:': 'deleted-elsewhere', 'anthropic:': 'never-sent'})
        device = Device(tmp_path, backup, vault)
        device.history = CloudHistory(tmp_path, SUBJECT, 'token', vault, device.mark, known_keys=['gemini:', 'openai:', 'not-here:', 3])
        device.history.worker.cancel()
        await device.history.client.aclose()
        device.history.client = httpx.AsyncClient(transport=httpx.MockTransport(backup))
        assert device.queued() == {'anthropic:': 0}
        assert not device.history.first_key_pull.is_set() and device.history.unsent_keys() == 0  # not answered yet
        await device.history._sync_keys_safely()
        assert device.history.first_key_pull.is_set()
        assert vault.get('openai:') is None and device.marks['openai:'] is False
        assert backup.keys == {'gemini:': 'kept', 'anthropic:': 'never-sent'}
        assert device.history.backed_up_keys() == ['anthropic:', 'gemini:']
        device.save('gemini:', 'changed')
        assert device.history.unsent_keys() == 1 and device.history.backed_up_keys() == ['anthropic:']
        await device.history.close()
    asyncio.run(main())


def test_first_key_pull_is_marked_even_when_the_backup_is_missing(tmp_path):
    async def scenario(backup, a):
        backup.fail = lambda request: httpx.Response(404)
        await a.history._sync_keys_safely()
        assert a.history.first_key_pull.is_set() and a.history.unsent_keys() == 0
    run(tmp_path, scenario)


def test_memory_keys_report_their_names(tmp_path):
    vault = Credentials(None)
    vault.set('gemini:', 'AIza')
    vault.session['openai:'] = 'sk'
    assert vault.names() == ['gemini:', 'openai:']
    saved = Credentials(tmp_path)
    saved.set('anthropic:', 'sk-ant')
    assert Credentials(tmp_path).names() == ['anthropic:']
    saved.delete('anthropic:')
    assert Credentials(tmp_path).names() == []


async def test_app_queues_every_saved_and_deleted_key(tmp_path, monkeypatch):
    async def idle(self):
        await asyncio.Event().wait()
    monkeypatch.setattr(CloudHistory, 'sync', idle)
    from chemez.app import create_app
    vault = Credentials(tmp_path / 'keys')
    app = create_app(tmp_path, 'test-token', vault)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test', headers={'Authorization': 'Bearer test-token'}) as client:
        assert (await client.post('/history/session', json={'subject': SUBJECT, 'token': 'cloud-token'})).status_code == 200
        cloud = app.state.cloud
        assert cloud.vault is vault and cloud.sync_keys
        queued = lambda: dict(cloud.db.execute('SELECT name,revision FROM key_queue'))
        assert (await client.put('/config', json={'provider': 'openai', 'model': 'test', 'api_key': 'sk-chat'})).status_code == 200
        assert (await client.put('/config/vision', json={'provider': 'compatible', 'endpoint': 'https://openrouter.ai/api/v1', 'model': 'test', 'api_key': 'sk-or'})).status_code == 200
        assert queued() == {'openai:': 1, 'vision:compatible:https://openrouter.ai/api/v1': 1}
        assert (await client.delete('/credentials')).status_code == 200
        assert (await client.delete('/config/vision')).status_code == 200
        assert queued() == {'openai:': 2, 'vision:compatible:https://openrouter.ai/api/v1': 2}
        assert vault.get('openai:') is None
        assert (await client.post('/history/session', json={})).status_code == 200
        assert app.state.cloud is None
