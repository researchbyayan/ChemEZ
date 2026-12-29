import json
import time

import httpx
import pytest

from chemez import cloud_history
from chemez.providers import ProviderError
from web import accounts, publik, sessions as sessions_module
from web.net import PublicOnlyTransport, is_public
from web.server import create_web_app
from web.seal import Seal
from web.sessions import Sessions, web_provider
from web.tests.fakes import PASSWORD, Backup, FakeProvider, FakePublik, fake_auth, serve

PROFILE = {'name': 'Ana', 'birth_year': 2000, 'country': 'Canada', 'level': 'undergraduate', 'consent_version': '2026-12-26', 'consent_at': '2026-12-27T00:00:00Z', 'updates_opt_in': False}
SECRET = 'a-test-secret-' * 3
CONFIG = {'provider': 'openai', 'model': 'pretend-model', 'endpoint': ''}


@pytest.fixture
def web(monkeypatch, tmp_path):
    pretend, auth_app = FakePublik(), fake_auth()
    backup = Backup(pretend)
    cloud, auth, money = serve(backup.app), serve(auth_app), serve(pretend.app)
    monkeypatch.setattr(publik, 'ORIGIN', money.address)
    monkeypatch.setenv('PUBLIK_APP_TOKEN', 'pat_pretend')
    monkeypatch.setattr(cloud_history, 'ENDPOINT', cloud.address + '/')
    monkeypatch.setattr(accounts, 'AUTH_URL', auth.address)
    (tmp_path / 'web.html').write_text('<title>ChemEZ</title>')
    (tmp_path / 'assets').mkdir()
    (tmp_path / 'assets' / 'a.js').write_text('1')

    class Web:
        def __init__(self):
            self.backup, self.publik, self.auth = backup, pretend, auth_app.state
            self.clients = []
            self.start_server()

        def start_server(self):
            self.app = create_web_app('http://127.0.0.1/chemez', tmp_path, SECRET, Sessions(FakeProvider))
            self.server = serve(self.app)

        def restart(self):
            self.server.finish()
            self.start_server()
            for client in self.clients:
                client.base_url = self.server.address + '/chemez/api/'

        def browser(self, email=None, profile=True):
            client = httpx.Client(base_url=self.server.address + '/chemez/api/', headers={'x-chemez': '1'}, timeout=30)
            self.clients.append(client)
            if email:
                assert client.post('sign-in', json={'email': email, 'password': PASSWORD, 'mode': 'login'}).json() == {'ok': True}
                if profile:
                    assert client.put('profile', json=PROFILE).json() == {'ok': True}
                hand_back(client)
            return client

        @staticmethod
        def publik_address():
            return money.address
    made = Web()
    yield made
    for client in made.clients:
        client.close()
    for server in (made.server, cloud, auth, money):
        server.finish()


def hand_back(client, copy=None):
    """What the page does when it opens: returns the browser's sealed study copy."""
    who = client.get('account').json()
    if who['restore']:
        client.put('study', json={'account_key': who['account_key'], 'copy': copy}).raise_for_status()
    return who


def ask(client, text='What is aspirin?'):
    with client.stream('POST', 'backend/chat', json={'text': text, 'images': [], 'conversation_id': None}) as response:
        assert response.status_code == 200, response.read()
        return [(time.monotonic(), json.loads(line)) for line in response.iter_lines() if line.strip()]


def test_nothing_is_available_before_signing_in(web):
    client = web.browser()
    assert client.get('account').json()['method'] is None
    for method, path in (('GET', 'backend/conversations'), ('GET', 'backend/config'), ('POST', 'backend/chat'), ('GET', 'profile'), ('POST', 'delete-chats')):
        assert client.request(method, path, **({'json': {}} if method == 'POST' else {})).status_code == 401, path
    assert not web.app.state.sessions.open_sessions


def test_a_made_up_or_ended_session_is_refused(web):
    client = web.browser()
    client.cookies.set('chemez_session', Seal('another-secret-' * 3).close('session', {'id': 'x', 'method': 'email', 'subject': 'x', 'jar': ''}))
    assert client.get('backend/conversations').status_code == 401
    assert client.get('account').json()['expired'] is True


def test_the_page_never_sees_the_session_or_the_key(web):
    client = web.browser()
    response = client.post('sign-in', json={'email': 'a@example.com', 'password': PASSWORD})
    hand_back(client)
    saved = client.put('backend/config', json={**CONFIG, 'api_key': 'very-private-key'})
    for cookies in (response.headers.get_list('set-cookie'), saved.headers.get_list('set-cookie')):
        assert cookies and all('HttpOnly' in c and 'SameSite=lax' in c and 'Path=/chemez' in c for c in cookies)
    everything = saved.text + str(client.cookies) + client.get('account').text + client.get('backend/config').text
    assert 'very-private-key' not in everything and 'e30.' not in everything


def test_the_wrong_password_is_explained_and_attempts_are_limited(web):
    client = web.browser()
    answer = client.post('sign-in', json={'email': 'a@example.com', 'password': 'not-the-password'}).json()
    assert answer['ok'] is False and answer['code'] == 'PASSWORD_UNAVAILABLE_OR_WRONG'
    codes = [client.post('sign-in', json={'email': 'a@example.com', 'password': 'not-the-password'}).status_code for _ in range(13)]
    assert codes[-1] == 429


def test_another_site_cannot_act_for_a_visitor(web):
    client = web.browser('a@example.com')
    del client.headers['x-chemez']
    assert client.post('sign-out').status_code == 403
    assert client.delete('backend/credentials').status_code == 403
    assert client.post('backend/chat', json={'text': 'hi', 'images': []}).status_code == 403


def test_people_never_see_each_others_chats_or_keys(web):
    ana, ben = web.browser('ana@example.com'), web.browser('ben@example.com')
    ana.put('backend/config', json={**CONFIG, 'api_key': 'key-of-ana'}).raise_for_status()
    ben.put('backend/config', json={**CONFIG, 'api_key': 'key-of-ben'}).raise_for_status()
    FakeProvider.keys_seen.clear()
    ask(ana, 'A private question from Ana')
    chat = ana.get('backend/conversations').json()[0]
    assert ben.get('backend/conversations').json() == []
    assert ben.get('backend/conversations/' + chat['id']).status_code == 404
    assert ben.get('backend/conversations/search?q=private').json() == []
    assert set(FakeProvider.keys_seen) == {'key-of-ana'}
    # One person's saved services do not open with another person's sign-in.
    stolen = httpx.Client(base_url=web.server.address + '/chemez/api/', headers={'x-chemez': '1'}, timeout=30)
    web.clients.append(stolen)
    stolen.post('sign-in', json={'email': 'ben@example.com', 'password': PASSWORD})
    stolen.cookies.set('chemez_ai', ana.cookies['chemez_ai'], domain='127.0.0.1', path='/chemez')
    hand_back(stolen)
    assert stolen.get('backend/config').json()['has_key'] is False
    assert 'key-of' not in ana.get('backend/config').text


def test_answers_arrive_word_by_word_and_are_kept(web):
    client = web.browser('a@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'k'}).raise_for_status()
    events = ask(client)
    kinds = [event['type'] for _, event in events]
    assert kinds[0] == 'start' and kinds[-1] == 'done'
    assert events[-1][0] - events[0][0] > 0.3  # not held back and delivered at once
    saved = client.get('backend/conversations/' + events[0][1]['conversation_id']).json()
    assert [m['role'] for m in saved['messages']] == ['user', 'assistant']


def test_a_restart_loses_nothing_and_keeps_people_signed_in(web):
    client = web.browser('a@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'saved-key'}).raise_for_status()
    ask(client)
    client.post('backend/study/flashcards', json={'topic': 'Esters', 'front': 'Aspirin?', 'back': 'An ester'}).raise_for_status()
    copy = client.get('study').json()['copy']
    before = client.get('backend/conversations').json()
    web.restart()
    assert client.get('backend/conversations').status_code == 428  # the page hands its copy back, then asks again
    assert hand_back(client, copy)['name'] == 'Ana'
    assert [c['id'] for c in client.get('backend/conversations').json()] == [c['id'] for c in before]
    cards = client.get('backend/study/flashcards').json()
    assert cards['total_count'] == 1 and cards['cards'][0]['front'] == 'Aspirin?'
    config = client.get('backend/config').json()
    assert config['has_key'] and config['config']['model'] == 'pretend-model'
    assert client.get('backend/conversations/' + before[0]['id']).json()['messages']
    # Handing an old copy back again changes nothing.
    client.put('study', json={'account_key': client.get('account').json()['account_key'], 'copy': copy})
    assert client.get('backend/study/flashcards').json()['total_count'] == 1


def test_a_study_copy_opens_only_for_its_owner(web):
    ana, ben = web.browser('ana@example.com'), web.browser('ben@example.com', profile=False)
    ana.post('backend/study/flashcards', json={'topic': 'T', 'front': 'private', 'back': 'B'}).raise_for_status()
    copy = ana.get('study').json()['copy']
    assert 'private' not in copy
    web.restart()
    assert ben.put('study', json={'account_key': ana.get('account').json()['account_key'], 'copy': copy}).status_code == 409
    hand_back(ben, copy)
    assert ben.get('backend/study/flashcards').json()['total_count'] == 0


def test_a_long_visit_renews_its_sign_in(web):
    web.auth.lifetime = 1  # every token has run out by the next request
    client = web.browser('a@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'k'}).raise_for_status()
    first = next(iter(web.app.state.sessions.open_sessions.values()))
    token = first.token
    time.sleep(1.1)
    web.auth.lifetime = 900
    ask(client)
    assert first.token != token and first.cloud.client.headers['authorization'].endswith(first.token)
    until = time.monotonic() + 10
    while not any(space['chats'] for space in web.backup.accounts.values()) and time.monotonic() < until:
        time.sleep(0.1)
    assert any(space['chats'] for space in web.backup.accounts.values())
    web.auth.ended, first.expires = True, 0
    assert client.get('backend/conversations').status_code == 401


def test_recent_chats_can_be_searched_after_a_restart(web):
    client = web.browser('a@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'k'}).raise_for_status()
    ask(client, 'Something about paracetamol')
    web.restart()
    hand_back(client)
    until = time.monotonic() + 10
    while not client.get('backend/conversations/search?q=paracetamol').json() and time.monotonic() < until:
        time.sleep(0.1)
    assert len(client.get('backend/conversations/search?q=paracetamol').json()) == 1


def test_two_browsers_of_one_account_share_chats_but_not_sessions(web):
    one = web.browser('a@example.com')
    one.put('backend/config', json={**CONFIG, 'api_key': 'k'}).raise_for_status()
    ask(one)
    until = time.monotonic() + 10
    while not any(space['chats'] for space in web.backup.accounts.values()) and time.monotonic() < until:
        time.sleep(0.1)
    two = web.browser('a@example.com', profile=False)
    assert len(two.get('backend/conversations').json()) == 1
    assert one.post('sign-out').json() == {'ok': True}
    assert one.get('backend/conversations').status_code == 401
    assert two.get('backend/conversations').status_code == 200


def test_signing_out_removes_the_working_copy(web):
    client = web.browser('a@example.com')
    client.get('backend/conversations')
    session = next(iter(web.app.state.sessions.open_sessions.values()))
    assert session.directory.exists()
    client.post('sign-out').raise_for_status()
    assert not session.directory.exists() and not web.app.state.sessions.open_sessions
    assert 'chemez_session' not in client.cookies and 'chemez_ai' not in client.cookies


def test_children_are_turned_away_and_nothing_is_kept(web):
    client = web.browser('a@example.com', profile=False)
    assert client.get('profile').json() is None
    young = client.put('profile', json={**PROFILE, 'birth_year': time.gmtime().tm_year - 10}).json()
    assert young['blocked'] and young['signed_out'] and all(not space['profile'] for space in web.backup.accounts.values())
    assert client.get('account').json()['method'] is None and not web.app.state.sessions.open_sessions


def test_an_unreachable_backup_never_looks_like_an_empty_account(web):
    client = web.browser('a@example.com')
    web.restart()
    web.backup.down = True
    assert client.get('account').status_code == 503
    assert client.get('backend/conversations').status_code == 503
    web.backup.down = False
    hand_back(client)
    assert client.get('backend/conversations').status_code == 200


def test_deleting_the_account_removes_the_online_copy(web):
    client = web.browser('a@example.com')
    assert client.post('delete-account', json={'confirm': 'no'}).json()['ok'] is False
    assert web.backup.accounts
    assert client.post('delete-account', json={'confirm': 'DELETE'}).json() == {'ok': True}
    assert not web.backup.accounts and not web.app.state.sessions.open_sessions


def test_deleting_all_chats(web):
    client = web.browser('a@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'k'}).raise_for_status()
    ask(client)
    assert client.post('delete-chats').json() == {'ok': True}
    assert client.get('backend/conversations').json() == []


def test_google_sign_in(web):
    client = web.browser()
    start = client.get('google')
    assert start.status_code == 303 and start.headers['location'].startswith('https://accounts.example/start')
    assert client.get('google/finish', params={'neon_auth_session_verifier': 'v1'}).status_code == 303
    assert client.get('account').json()['method'] == 'google'
    stranger = web.browser()
    assert 'signin=' in stranger.get('google/finish', params={'neon_auth_session_verifier': 'v1'}).headers['location']
    assert stranger.get('account').json()['method'] is None


def test_publik_sign_in(web):
    client = web.browser()
    started = client.post('publik/start').json()
    assert started['ok'] and started['url'].startswith(web.publik_address() + '/embed/claim/')
    assert client.post('publik/start').json()['url'] == started['url'] and len(web.publik.installs) == 1  # one install, however often it is pressed
    assert client.post('publik/finish').json()['code'] == 'CANCELLED'
    httpx.post(started['url'].replace('/embed/claim/', '/claim/'))
    assert client.post('publik/finish').json() == {'ok': True}
    client.put('profile', json=PROFILE).raise_for_status()
    who = hand_back(client)
    assert who['method'] == 'publik' and who['name'] == 'Ana'
    config = client.get('backend/config').json()
    assert config['ready'] and config['config']['model'] == 'publik-balanced' and config['config']['endpoint'] == web.publik_address() + '/api/v1'
    status = client.get('publik/status')
    assert status.json()['used_percent'] == 25 and status.json()['plan'] == 'Starter' and '1234567' not in status.text
    assert client.post('publik/plan').json()['url'].startswith(web.publik_address() + '/embed/plan/')
    FakeProvider.keys_seen.clear()
    ask(client)
    assert set(FakeProvider.keys_seen) == set(web.publik.people)
    assert 'pk_' not in str(client.cookies) + config.__repr__()
    client.put('backend/config', json={**config['config'], 'model': 'publik-smart'}).raise_for_status()
    web.restart()
    hand_back(client)
    assert client.get('backend/config').json()['config']['model'] == 'publik-smart' and len(client.get('backend/conversations').json()) == 1
    assert {event['event'] for event in web.publik.events} == {'app_opened'} and web.publik.events[0]['install_id'] == web.publik.installs[0]['install_id']
    web.publik.keys.clear()
    web.publik.people.clear()
    web.restart()
    assert client.get('account').json()['expired'] is True


def test_publik_without_its_token_says_so(web, monkeypatch, tmp_path):
    monkeypatch.delenv('PUBLIK_APP_TOKEN')
    monkeypatch.setattr(publik, 'TOKEN_FILE', tmp_path / 'none.txt')
    answer = web.browser().post('publik/start').json()
    assert answer['ok'] is False and 'not set up' in answer['message']


def test_only_publiks_own_pages_are_framed():
    assert publik.frame_url({'embed_url': 'https://publikhq.com/embed/claim/a'}) == 'https://publikhq.com/embed/claim/a'
    for url in ('https://publikhq.com.evil.example/embed/claim/a', 'https://publikhq.com/other', 'javascript:alert(1)', None):
        assert publik.frame_url({'embed_url': url}) is None


def test_long_keys_never_make_a_cookie_the_browser_drops(web):
    client = web.browser('a@example.com')
    import secrets
    for service in ('openai', 'anthropic', 'gemini'):
        saved = client.put('backend/config', json={'provider': service, 'model': 'm', 'endpoint': '', 'api_key': secrets.token_urlsafe(1200)})
        saved.raise_for_status()
        assert all(len(cookie) < 4096 for cookie in saved.headers.get_list('set-cookie'))
    web.restart()
    hand_back(client)
    assert client.get('backend/config').json()['has_key']  # the one in use is kept


def test_switching_accounts_puts_the_first_copy_away(web):
    client = web.browser('ana@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'key-of-ana'}).raise_for_status()
    ask(client)
    client.post('sign-in', json={'email': 'ben@example.com', 'password': PASSWORD}).raise_for_status()
    hand_back(client)
    assert client.get('backend/conversations').json() == [] and client.get('backend/config').json()['has_key'] is False
    assert len(web.app.state.sessions.open_sessions) == 1


def test_an_openrouter_reply_that_was_not_asked_for_is_ignored(web):
    client = web.browser('a@example.com')
    start = client.get('openrouter')
    assert start.headers['location'].startswith('https://openrouter.ai/auth?')
    assert client.get('openrouter/finish', params={'code': 'x', 'state': 'made-up'}).headers['location'].endswith('openrouter=failed')


def test_only_the_routes_the_app_uses_are_open(web):
    client = web.browser('a@example.com')
    assert client.post('backend/history/session', json={'subject': 'x'}).status_code == 404
    assert client.get('backend/health').status_code == 404
    assert client.get('backend/conversations/%2e%2e/health').status_code == 404
    assert client.post('backend/chat', content=bytes(25 * 1024 * 1024)).status_code == 413


def test_files_outside_the_site_are_never_served(web):
    client = httpx.Client(base_url=web.server.address)
    assert client.get('/chemez/').text == '<title>ChemEZ</title>'
    assert client.get('/chemez/').headers['x-frame-options'] == 'SAMEORIGIN'
    assert client.get('/chemez/assets/a.js').status_code == 200
    assert client.get('/chemez/%2e%2e/%2e%2e/etc/passwd').text in ('<title>ChemEZ</title>', '{"detail":"Not found."}')
    assert client.get('/chemez/missing.js').status_code == 404


@pytest.mark.parametrize('address,public', [
    ('8.8.8.8', True), ('2606:4700:4700::1111', True), ('127.0.0.1', False), ('10.0.0.5', False), ('192.168.1.1', False), ('169.254.169.254', False),
    ('100.64.0.1', False), ('0.0.0.0', False), ('::1', False), ('fd00::1', False), ('::ffff:10.0.0.1', False), ('64:ff9b::a00:1', False), ('224.0.0.1', False)])
def test_which_addresses_are_public(address, public):
    assert is_public(address) is public


async def test_the_server_never_calls_its_own_network():
    reached = []

    async def record(request):
        reached.append((request.url.host, request.headers['host'], request.extensions.get('sni_hostname')))
        return httpx.Response(200)

    async def names(host, _port):
        return {'api.example.com': ['93.184.216.34'], 'inside.example.com': ['10.0.0.5'], 'mixed.example.com': ['93.184.216.34', '127.0.0.1']}.get(host, [host])
    async with httpx.AsyncClient(transport=PublicOnlyTransport(httpx.MockTransport(record), names)) as client:
        await client.get('https://api.example.com/v1')
        for url in ('https://inside.example.com', 'https://mixed.example.com', 'http://api.example.com', 'https://127.0.0.1', 'https://169.254.169.254/latest'):
            with pytest.raises(httpx.ConnectError):
                await client.get(url)
    assert reached == [('93.184.216.34', 'api.example.com', 'api.example.com')]


async def test_services_on_the_visitors_own_computer_are_refused():
    for config in ({'provider': 'ollama', 'model': 'llama', 'endpoint': 'http://127.0.0.1:11434/v1'},
                   {'provider': 'compatible', 'model': 'x', 'endpoint': 'https://localhost:8443/v1', 'auth_mode': 'api_key'}):
        with pytest.raises(ProviderError):
            async for _ in web_provider(config, 'k').stream([{'role': 'user', 'content': 'hi'}]):
                pass


async def test_a_full_server_says_so_instead_of_dropping_work(monkeypatch):
    monkeypatch.setattr(sessions_module, 'MAX_SESSIONS', 0)
    pool = Sessions(FakeProvider)
    with pytest.raises(sessions_module.Busy):
        await pool.make_room()
    await pool.close()


def test_the_publik_token_comes_from_the_shipped_file_unless_one_is_set(monkeypatch, tmp_path):
    file = tmp_path / 'token.txt'
    file.write_text('pat_from_file\n')
    monkeypatch.setattr(publik, 'TOKEN_FILE', file)
    monkeypatch.setenv('PUBLIK_APP_TOKEN', 'pat_pretend')
    assert publik.app_token() == 'pat_pretend'
    monkeypatch.setenv('PUBLIK_APP_TOKEN', '')
    assert publik.app_token() == 'pat_from_file' and publik.ready()


def test_about_you_is_asked_once_even_when_the_backup_cannot_hold_it(web, monkeypatch):
    # The older backup service answers the profile address with a list of chats and refuses to save one.
    real = sessions_module.Session.backup

    async def older(self, method, path, **options):
        if path == '/profile':
            status, answer = (200, []) if method == 'GET' else (400, {})
            return httpx.Response(status, json=answer, request=httpx.Request(method, 'http://backup/profile'))
        return await real(self, method, path, **options)

    monkeypatch.setattr(sessions_module.Session, 'backup', older)
    client = web.browser('a@example.com', profile=False)
    assert client.get('profile').json() is None
    assert client.put('profile', json={**PROFILE, 'country': ' '}).json()['ok'] is False
    assert client.put('profile', json=PROFILE).json() == {'ok': True}
    web.restart()
    assert client.get('profile').json()['name'] == PROFILE['name'] and client.get('account').json()['profile_complete']
    # Signing out and in again as the same person does not ask again; somebody else is still asked.
    client.post('sign-out').raise_for_status()
    client.post('sign-in', json={'email': 'a@example.com', 'password': PASSWORD}).raise_for_status()
    assert client.get('account').json()['profile_complete']
    client.post('sign-out').raise_for_status()
    client.post('sign-in', json={'email': 'b@example.com', 'password': PASSWORD}).raise_for_status()
    assert client.get('profile').json() is None


def backed_up_keys(web):
    return {name: key for space in web.backup.accounts.values() for name, key in space.get('keys', {}).items()}


def wait_for(check, seconds=10):
    until = time.monotonic() + seconds
    while not check() and time.monotonic() < until:
        time.sleep(0.1)
    return check()


def test_a_key_saved_in_one_browser_is_ready_in_another(web):
    one = web.browser('a@example.com')
    one.put('backend/config', json={**CONFIG, 'api_key': 'key-from-one'}).raise_for_status()
    assert wait_for(lambda: backed_up_keys(web) == {'openai:': 'key-from-one'})
    # A fresh browser waits for the backed-up keys while it opens, so it never asks for this key again.
    two = web.browser('a@example.com', profile=False)
    assert two.get('backend/config').json()['saved_keys']['openai'] is True


def test_signing_out_waits_for_a_key_saved_a_moment_earlier(web):
    client = web.browser('a@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'key-saved-last'}).raise_for_status()
    # The worker sends keys every few seconds; signing out right away still waits for this one.
    assert client.post('sign-out').json() == {'ok': True}
    assert backed_up_keys(web) == {'openai:': 'key-saved-last'}


def test_a_key_deleted_elsewhere_does_not_come_back_from_the_browser(web):
    client = web.browser('a@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'key-to-delete'}).raise_for_status()
    assert wait_for(lambda: backed_up_keys(web) == {'openai:': 'key-to-delete'})
    client.get('backend/config').raise_for_status()  # the browser's sealed copy now notes the key is backed up
    web.restart()
    for space in web.backup.accounts.values():
        space['keys'].clear()  # deleted on another computer meanwhile
    hand_back(client)
    config = client.get('backend/config').json()
    assert config['has_key'] is False and config['saved_keys']['openai'] is False
    # The first pull and push finish while the browser opens, so a key sent again would be here already.
    assert backed_up_keys(web) == {}


def test_keys_kept_by_the_browser_before_key_backup_are_sent_once(web):
    client = web.browser('a@example.com')
    subject = next(iter(web.app.state.sessions.open_sessions.values())).subject  # a plain attribute, no database
    web.restart()
    # A sealed copy written before key backup existed has no note of what is backed up.
    client.cookies.set('chemez_ai', Seal(SECRET).close('ai:' + subject, {'chat': CONFIG, 'vision': None, 'keys': {'openai:': 'older-key'}}), domain='127.0.0.1', path='/chemez')
    hand_back(client)
    assert client.get('backend/config').json()['has_key'] is True
    assert wait_for(lambda: backed_up_keys(web) == {'openai:': 'older-key'})


async def test_unsaved_counts_keys_once_the_key_backup_has_answered(tmp_path):
    from types import SimpleNamespace
    from chemez.storage import Credentials
    history = cloud_history.CloudHistory(tmp_path, '11111111-2222-3333-4444-555555555555', 'token', Credentials(None))
    history.worker.cancel()
    try:
        session = SimpleNamespace(cloud=history)
        history.key_changed('openai:')
        assert sessions_module.Session.unsaved(session) == 0  # an older backup without key backup is not waited for
        history.keys_answered = True
        assert sessions_module.Session.unsaved(session) == 1
        history.keys_rejected['openai:'] = 1
        assert sessions_module.Session.unsaved(session) == 0
    finally:
        await history.close()


def test_gzip_and_immutable_asset_caching_without_buffering_chat_stream(web, tmp_path):
    (tmp_path / 'assets' / 'bundle.js').write_text('console.log("chemistry");\n' * 200)
    raw = httpx.Client(base_url=web.server.address, timeout=30)
    try:
        html = raw.get('/chemez/')
        assert html.status_code == 200
        assert html.headers.get('cache-control') == 'no-cache'

        asset = raw.get('/chemez/assets/bundle.js', headers={'Accept-Encoding': 'gzip'})
        assert asset.status_code == 200
        assert asset.headers.get('content-encoding') == 'gzip'
        assert asset.headers.get('cache-control') == 'public, max-age=31536000, immutable'
    finally:
        raw.close()

    client = web.browser('a@example.com')
    client.put('backend/config', json={**CONFIG, 'api_key': 'k'}).raise_for_status()
    with client.stream('POST', 'backend/chat', json={'text': 'What is aspirin?', 'images': [], 'conversation_id': None}, headers={'Accept-Encoding': 'gzip'}) as resp:
        assert resp.status_code == 200
        assert resp.headers.get('content-encoding') != 'gzip'
        assert resp.headers.get('x-accel-buffering') == 'no'
        lines = [json.loads(line) for line in resp.iter_lines() if line.strip()]
    assert any(ev['type'] == 'done' for ev in lines)


async def test_streaming_safe_gzip_middleware_excludes_ndjson_and_sse_directly():
    from fastapi import FastAPI
    from fastapi.responses import PlainTextResponse, StreamingResponse
    from web.server import StreamingSafeGZipMiddleware

    mini = FastAPI()
    mini.add_middleware(StreamingSafeGZipMiddleware, minimum_size=1024)

    @mini.get('/ndjson')
    async def ndjson_route():
        async def gen():
            for i in range(40):
                yield json.dumps({'type': 'draft_delta', 'delta': f'chunk-{i} ' + ('x' * 64)}) + '\n'
        return StreamingResponse(gen(), media_type='application/x-ndjson')

    @mini.get('/sse')
    async def sse_route():
        async def gen():
            for i in range(40):
                yield f'data: event-{i} ' + ('y' * 64) + '\n\n'
        return StreamingResponse(gen(), media_type='text/event-stream')

    @mini.get('/text')
    async def text_route():
        return PlainTextResponse('compressible chemistry text\n' * 100)

    async with httpx.AsyncClient(transport=httpx.ASGITransport(app=mini), base_url='http://test', headers={'Accept-Encoding': 'gzip'}) as client:
        nd = await client.get('/ndjson')
        assert nd.status_code == 200
        assert 'content-encoding' not in nd.headers
        assert len(nd.text.splitlines()) == 40

        sse = await client.get('/sse')
        assert sse.status_code == 200
        assert 'content-encoding' not in sse.headers
        assert 'event-39' in sse.text

        txt = await client.get('/text')
        assert txt.status_code == 200
        assert txt.headers.get('content-encoding') == 'gzip'
