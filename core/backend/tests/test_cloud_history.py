import asyncio
import base64
import gzip
import hashlib
import io
import json
from uuid import uuid4

import httpx
import pytest
from fastapi import HTTPException
from PIL import Image

from chemez import cloud_history
from chemez.cloud_history import CloudHistory, _account_folder_name, _compress_images, _to_webp_bytes

SUBJECT = '11111111-2222-3333-4444-555555555555'


class Cloud:
    """In-memory stand-in for cloud/history/index.mjs."""
    def __init__(self):
        self.chats, self.requests, self.fail, self.during_get = {}, [], None, None

    def save(self, cid, body):
        self.chats[cid] = body
        return self.etag(cid)

    def etag(self, cid):
        return '"' + hashlib.sha256(self.chats[cid]).hexdigest() + '"'

    def archive(self, cid):
        return json.loads(self.chats[cid])

    async def __call__(self, request):
        cid = request.url.params.get('id')
        self.requests.append((request.method, cid))
        if self.fail and (response := self.fail(request)):
            return response
        if request.method == 'GET' and not cid:
            rows = [{k: json.loads(b)['conversation'][k] for k in ('id', 'title', 'updated', 'pinned', 'archived')} for b in self.chats.values()]
            if self.during_get:
                await self.during_get()
            return httpx.Response(200, json=rows)
        if request.method == 'GET':
            if cid not in self.chats:
                return httpx.Response(404)
            body, etag = self.chats[cid], self.etag(cid)
            if self.during_get:
                await self.during_get()
            if request.headers.get('if-none-match') == etag:
                return httpx.Response(304, headers={'ETag': etag})
            return httpx.Response(200, content=gzip.compress(body), headers={'ETag': etag})
        if request.method == 'DELETE':
            self.chats.pop(cid, None)
            return httpx.Response(204)
        base = request.headers.get('if-match')
        if cid in self.chats and base and base != self.etag(cid):
            return httpx.Response(409, headers={'ETag': self.etag(cid)})
        return httpx.Response(204, headers={'ETag': self.save(cid, request.content)})


def run(tmp_path, scenario, devices=1):
    async def main():
        cloud, histories = Cloud(), []
        for n in range(devices):
            history = CloudHistory(tmp_path / str(n), SUBJECT, 'token')
            history.worker.cancel()  # tests push by hand
            await history.client.aclose()
            history.client = httpx.AsyncClient(transport=httpx.MockTransport(cloud))
            histories.append(history)
        try:
            await scenario(cloud, *histories)
        finally:
            for history in histories:
                await history.close()
    asyncio.run(main())


def queue(history):
    return {cid: op for cid, op in history.db.execute('SELECT id,op FROM sync_queue')}


def texts(history, cid):
    return [m['content'] for m in history.store.messages(cid)]


def chat(history, *messages, title='Chat'):
    cid = history.store.create(title)
    for text in messages:
        history.store.add(cid, 'user', text)
    return cid


def test_edit_during_upload_stays_queued(tmp_path):
    async def scenario(cloud, a):
        cid = chat(a, 'one')
        def edit(request):
            if request.method == 'PUT' and len(a.store.messages(cid)) == 1:
                a.store.add(cid, 'user', 'two')
        cloud.fail = edit
        await a._push_all()
        assert queue(a) == {cid: 'put'}
        await a._push_all()
        assert queue(a) == {}
        assert [m['content'] for m in cloud.archive(cid)['messages']] == ['one', 'two']
    run(tmp_path, scenario)


def test_stale_download_never_replaces_a_newer_synced_edit(tmp_path):
    async def scenario(cloud, a):
        cid = chat(a, 'one')
        await a._push_all()
        a.db.execute('DELETE FROM sync_state')
        async def edit_and_sync():
            cloud.during_get = None
            a.store.add(cid, 'user', 'two')
            await a._push_all()
        cloud.during_get = edit_and_sync
        await a.hydrate(cid)
        assert texts(a, cid) == ['one', 'two']
    run(tmp_path, scenario)


def test_two_devices_editing_offline_keep_both_versions(tmp_path):
    async def scenario(cloud, a, b):
        cid = chat(a, 'one')
        await a._push_all()
        await b.hydrate(cid)
        a.store.add(cid, 'user', 'from a')
        b.store.add(cid, 'user', 'from b')
        await a._push_all()
        for _ in range(3):
            await b._push_all()
        assert texts(b, cid) == ['one', 'from a']
        copy = next(c for c in b.store.conversations() if c['id'] != cid)
        assert copy['title'] == 'Chat (copy)' and texts(b, copy['id']) == ['one', 'from b']
        assert set(cloud.chats) == {cid, copy['id']} and queue(b) == {}
        assert [m['content'] for m in cloud.archive(cid)['messages']] == ['one', 'from a']
    run(tmp_path, scenario, 2)


def test_rename_on_an_outdated_copy_keeps_the_newer_messages(tmp_path):
    async def scenario(cloud, a, b):
        cid = chat(a, 'one')
        await a._push_all()
        await b.hydrate(cid)
        a.store.add(cid, 'user', 'two')
        await a._push_all()
        b.store.update_conversation(cid, 'Renamed', False)
        for _ in range(2):
            await b._push_all()
        saved = cloud.archive(cid)
        assert saved['conversation']['title'] == 'Renamed'
        assert [m['content'] for m in saved['messages']] == ['one', 'two'] == texts(b, cid)
        assert len(b.store.conversations()) == 1 and queue(b) == {}
    run(tmp_path, scenario, 2)


def test_lost_reply_does_not_create_a_copy(tmp_path):
    async def scenario(cloud, a):
        cid = chat(a, 'one')
        await a._push_all()
        a.store.add(cid, 'user', 'two')
        def lose(request):
            cloud.save(cid, request.content)
            raise httpx.ReadTimeout('lost')
        cloud.fail = lose
        assert await a._push_all() == (True, None)
        cloud.fail = None
        a.store.add(cid, 'user', 'three')
        for _ in range(2):
            await a._push_all()
        assert [m['content'] for m in cloud.archive(cid)['messages']] == ['one', 'two', 'three']
        assert len(a.store.conversations()) == 1 and queue(a) == {}
    run(tmp_path, scenario)


@pytest.mark.parametrize('status', [400, 413, 500])
def test_one_refused_chat_does_not_block_the_others(tmp_path, status):
    async def scenario(cloud, a):
        bad, good = chat(a, 'bad'), chat(a, 'good')
        cloud.fail = lambda request: httpx.Response(status) if request.url.params.get('id') == bad else None
        for _ in range(3):
            await a._push_all()
        assert good in cloud.chats and queue(a) == {bad: 'put'}
        assert texts(a, bad) == ['bad']
        if status != 500:
            assert cloud.requests.count(('PUT', bad)) == 1
            a.store.add(bad, 'user', 'changed')
            cloud.fail = None
            await a._push_all()
            assert queue(a) == {}
    run(tmp_path, scenario)


def test_unpreparable_chat_does_not_stop_the_worker(tmp_path):
    async def scenario(cloud, a):
        bad, good = chat(a, {'text': float('nan')}), chat(a, {'label2': 'unpaired \ud83d surrogate'})
        await a._push_all()
        assert good in cloud.chats and queue(a) == {bad: 'put'}
    run(tmp_path, scenario)


def test_worker_survives_errors_and_keeps_the_queue_when_signed_out(tmp_path, monkeypatch):
    async def scenario(cloud, a):
        delays, outcomes = [], [RuntimeError('x'), (True, httpx.Response(401)), (True, httpx.Response(429, headers={'Retry-After': '20'})), (False, None)]
        async def push():
            outcome = outcomes.pop(0)
            if isinstance(outcome, Exception):
                raise outcome
            return outcome
        async def sleep(delay):
            delays.append(delay)
            if not outcomes:
                raise asyncio.CancelledError
        monkeypatch.setattr(a, '_push_all', push)
        monkeypatch.setattr(cloud_history.asyncio, 'sleep', sleep)
        with pytest.raises(asyncio.CancelledError):
            await a.sync()
        assert delays == [6.0, 60.0, 20.0, 3.0]
        monkeypatch.undo()
        cid = chat(a, 'one')
        cloud.fail = lambda request: httpx.Response(401)
        assert (await a._push_all())[0] and queue(a) == {cid: 'put'}
        assert [c['id'] for c in await a.listing()] == [cid]
        await a.hydrate(cid)
        assert texts(a, cid) == ['one']
    run(tmp_path, scenario)


def test_delete_during_upload_wins(tmp_path):
    async def scenario(cloud, a):
        cid = chat(a, 'one')
        def delete(request):
            if request.method == 'PUT':
                a.store.delete(cid)
        cloud.fail = delete
        await a._push_all()
        assert queue(a) == {cid: 'delete'}
        assert await a.listing() == []
        await a._push_all()
        assert cloud.chats == {} and queue(a) == {}
        with pytest.raises(HTTPException) as error:
            await a.hydrate(cid)
        assert error.value.status_code == 404
    run(tmp_path, scenario)


def test_listing_includes_a_chat_uploaded_while_it_loads(tmp_path):
    async def scenario(cloud, a):
        cid = chat(a, 'one')
        async def upload():
            cloud.during_get = None
            await a._push_all()
        cloud.during_get = upload
        assert [c['id'] for c in await a.listing()] == [cid] and queue(a) == {}
    run(tmp_path, scenario)


def test_reopening_after_restart_keeps_original_images(tmp_path):
    async def scenario(cloud, a):
        image = {'name': 'x', 'mime': 'image/png', 'data': picture(Image.new('RGB', (8, 8), 'red'))}
        cid = chat(a, {'text': 'q', 'images': [image]})
        await a._push_all()
        assert cloud.archive(cid)['messages'][0]['content']['images'][0]['mime'] == 'image/webp'
        again = CloudHistory(tmp_path / '0', SUBJECT, 'token')
        again.worker.cancel()
        await again.client.aclose()
        again.client = httpx.AsyncClient(transport=httpx.MockTransport(cloud))
        await again.hydrate(cid)
        assert texts(again, cid)[0]['images'] == [image]
        await again.close()
    run(tmp_path, scenario)


def test_damaged_download_keeps_the_local_copy(tmp_path):
    async def scenario(cloud, a):
        cid = chat(a, 'one')
        await a._push_all()
        cloud.fail = lambda request: httpx.Response(200, content=b'not gzip', headers={'ETag': '"bad"'})
        await a.hydrate(cid)
        assert texts(a, cid) == ['one'] and a._etag(cid) != '"bad"'
        with pytest.raises(HTTPException) as error:
            await a.hydrate(str(uuid4()))
        assert error.value.status_code == 502
    run(tmp_path, scenario)


def test_account_folders_reject_path_tricks():
    assert _account_folder_name('publik-' + 'a' * 32) == 'publik-' + 'a' * 32
    for subject in ('../x', 'publik-../../x', '', 'publik-' + 'A' * 32):
        with pytest.raises(ValueError):
            _account_folder_name(subject)


def picture(image, form='PNG', **options):
    out = io.BytesIO()
    image.save(out, form, **options)
    return base64.b64encode(out.getvalue()).decode()


def converted(encoded):
    return Image.open(io.BytesIO(_to_webp_bytes(base64.b64decode(encoded))))


def test_webp_keeps_transparency_rotation_and_16_bit_shades():
    palette = Image.new('P', (8, 8), 0)
    palette.putpalette([0, 0, 0, 255, 0, 0])
    assert converted(picture(palette, transparency=0)).convert('RGBA').getpixel((4, 4))[3] == 0
    exif = Image.Exif()
    exif[0x0112] = 6
    assert converted(picture(Image.new('RGB', (40, 20)), 'JPEG', exif=exif)).size == (20, 40)
    grey = converted(picture(Image.new('I;16', (8, 8), 32768))).convert('L').getpixel((4, 4))
    assert abs(grey - 128) < 6


def test_unreadable_image_is_uploaded_unchanged():
    value = {'mime': 'image/png', 'data': 'AAAA', 'note': 'keep'}
    assert _compress_images([value]) == [value]
