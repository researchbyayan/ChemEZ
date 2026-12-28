import asyncio
import base64
import gzip
import io
import json
import logging
import os
import re
import sqlite3
import time
from urllib.parse import urlparse
from uuid import UUID, uuid4

import httpx
from fastapi import HTTPException
from PIL import Image, ImageOps
from .storage import Store

ENDPOINT = 'https://br-small-mode-bejjy4h3-chathistory.compute.c-9.us-east-2.aws.neon.tech/'
log = logging.getLogger(__name__)
FIELDS = 'id,title,updated,pinned,archived,named'
MAX_IMAGE_EDGE = 1600
WEBP_QUALITY = 85
BASE_BACKOFF = 3.0
MAX_BACKOFF = 60.0
PUBLIK_SUBJECT_RE = re.compile(r'^publik-[a-f0-9]{32}$')
# Saved API keys are backed up here (GET -> {name: secret}, PUT {name, secret}, DELETE ?name=).
KEY_PATH = 'key-backup'
# Keys changed on another computer are fetched again at most this often, when the chat list is opened.
KEY_REFRESH_SECONDS = 600
URL_RE = re.compile(r'https?://\S+')


def key_sync_allowed() -> bool:
    """Session-only keys are never saved anywhere, and evaluation runs borrow another profile's keys."""
    return os.environ.get('CHEMEZ_SESSION_ONLY') != '1' and not os.environ.get('CHEMEZ_CREDENTIALS_FILE')


def _publik_key(name, secret=None) -> bool:
    """Publik hands out its own key at sign-in; it never belongs in the backup."""
    if isinstance(secret, str) and secret.startswith('pk_'):
        return True
    match = URL_RE.search(name or '')
    host = (urlparse(match.group(0)).hostname or '') if match else ''
    return host == 'publikhq.com' or host.endswith('.publikhq.com')


def _account_folder_name(subject: str) -> str:
    if PUBLIK_SUBJECT_RE.match(subject or ''):
        return subject
    return str(UUID(subject))


def _to_webp_bytes(raw: bytes) -> bytes:
    with Image.open(io.BytesIO(raw)) as img:
        img.load()
        # WebP is saved without EXIF, so a phone photo must be turned upright first.
        img = ImageOps.exif_transpose(img)
        if img.mode.startswith('I;16'):
            img = img.point(lambda value: value / 256).convert('L')
        if img.mode not in ('RGB', 'RGBA'):
            # Palette images can be transparent too; dropping that turns drawings black.
            img = img.convert('RGBA' if 'A' in img.mode or 'transparency' in img.info else 'RGB')
        if max(img.size) > MAX_IMAGE_EDGE:
            img.thumbnail((MAX_IMAGE_EDGE, MAX_IMAGE_EDGE), Image.Resampling.LANCZOS)
        out = io.BytesIO()
        img.save(out, format='WEBP', quality=WEBP_QUALITY, method=4)
        return out.getvalue()


def _compress_images(value):
    """Ensure only compressed WebP images are uploaded to cloud history."""
    if isinstance(value, list):
        return [_compress_images(item) for item in value]
    if isinstance(value, dict):
        result = {}
        mime = value.get('mime') or value.get('media_type')
        data = value.get('data')
        if isinstance(mime, str) and mime.startswith('image/') and isinstance(data, str) and mime != 'image/webp':
            try:
                compressed = _to_webp_bytes(base64.b64decode(data))
                encoded = base64.b64encode(compressed).decode('ascii')
                for k, v in value.items():
                    if k in ('mime', 'media_type'):
                        result[k] = 'image/webp'
                    elif k == 'data':
                        result[k] = encoded
                    elif k == 'dataUrl' and isinstance(v, str) and v.startswith('data:image/'):
                        result[k] = 'data:image/webp;base64,' + encoded
                    else:
                        result[k] = _compress_images(v)
                return result
            except Exception:
                pass
        for k, v in value.items():
            if isinstance(v, str) and v.startswith('data:image/') and not v.startswith('data:image/webp;base64,') and ';base64,' in v:
                try:
                    raw = base64.b64decode(v.split(';base64,', 1)[1])
                    result[k] = 'data:image/webp;base64,' + base64.b64encode(_to_webp_bytes(raw)).decode('ascii')
                    continue
                except Exception:
                    pass
            result[k] = _compress_images(v)
        return result
    return value


def _retry_delay(response, current: float) -> float:
    retry_after = response.headers.get('Retry-After') if response is not None else None
    if retry_after:
        try:
            return min(MAX_BACKOFF, max(BASE_BACKOFF, float(retry_after)))
        except ValueError:
            pass
    return min(MAX_BACKOFF, max(BASE_BACKOFF, current * 2))


def _pack(chat, messages) -> bytes:
    # ASCII escapes keep unpaired surrogates in pasted text from breaking the upload.
    return json.dumps({'conversation': chat, 'messages': _compress_images(messages)}, allow_nan=False, separators=(',', ':')).encode()


def _unpack(content: bytes, cid: str):
    archive = json.loads(gzip.decompress(content))
    chat, messages = archive['conversation'], archive['messages']
    if chat['id'] != cid:
        raise ValueError('Backup identity mismatch.')
    row = (cid, chat['title'], chat['updated'], int(bool(chat.get('pinned'))), int(bool(chat.get('archived'))), int(bool(chat.get('named'))))
    for message in messages:
        message['id'], message['role'], message['content']
    return row, messages


class CloudHistory:
    """Account-local working copy with a persistent queue, backoff, ETag caching, and WebP-only cloud uploads.

    With a vault it also backs up the account's saved API keys, so they come back on any computer or browser.
    """
    def __init__(self, directory, subject, token, vault=None, mark_key=None, sync_keys=True, known_keys=None):
        folder = directory / 'accounts' / _account_folder_name(subject)
        folder.mkdir(parents=True, exist_ok=True)
        self.store = Store(folder)
        self.client = httpx.AsyncClient(
            headers={'Authorization': 'Bearer ' + token, 'Cache-Control': 'no-store'},
            timeout=45,
            follow_redirects=False,
        )
        self.failures = {}  # chat id -> failed tries, so one bad chat goes to the back of the line
        self.rejected = {}  # chat id -> revision the cloud will never accept
        self.vault, self.mark_key = vault, mark_key or (lambda name, present: None)
        self.sync_keys = bool(sync_keys and vault is not None and key_sync_allowed())
        self.keys_pulled_at = 0.0  # 0 means fetch the backed-up keys before sending any
        self.keys_retry_at, self.key_delay = 0.0, BASE_BACKOFF
        self.keys_rejected = {}  # key name -> revision the cloud will never accept
        self.keys_answered = False  # the key backup has answered once, so waiting for it is worthwhile
        self.first_key_pull = asyncio.Event()  # set after the first try to fetch the backed-up keys
        self.db = self.store.db
        self.db.executescript("""
          CREATE TABLE IF NOT EXISTS sync_queue(id TEXT PRIMARY KEY, op TEXT, revision INTEGER);
          -- The cloud version each local copy was last level with.
          CREATE TABLE IF NOT EXISTS sync_state(id TEXT PRIMARY KEY, etag TEXT NOT NULL);
          CREATE TRIGGER IF NOT EXISTS queue_chat_update AFTER UPDATE ON conversations BEGIN
            INSERT INTO sync_queue VALUES(NEW.id,'put',1) ON CONFLICT(id) DO UPDATE SET op='put',revision=revision+1;
          END;
          CREATE TRIGGER IF NOT EXISTS queue_chat_delete AFTER DELETE ON conversations BEGIN
            INSERT INTO sync_queue VALUES(OLD.id,'delete',1) ON CONFLICT(id) DO UPDATE SET op='delete',revision=revision+1;
          END;
          -- Key names waiting to be sent. Revision 0 only fills a gap: a key already in the backup wins.
          CREATE TABLE IF NOT EXISTS key_queue(name TEXT PRIMARY KEY, revision INTEGER);
          -- Key names the account's backup holds, so a key removed on another computer is removed here too.
          CREATE TABLE IF NOT EXISTS key_known(name TEXT PRIMARY KEY);
        """)
        self._seed_keys(known_keys)
        if not self.sync_keys:
            self.first_key_pull.set()
        self.worker = asyncio.create_task(self.sync())

    def adopt_earlier(self, earlier):
        """Move chats saved before accounts existed into this account, once, and queue them for its backup.

        The first account to ask owns them, so they never reach the next person who signs in. The originals are
        removed only when every message is safely on disk here.
        """
        old, subject = earlier.db, self.store.directory.name
        with old:
            old.execute('CREATE TABLE IF NOT EXISTS earlier_chats(id INTEGER PRIMARY KEY CHECK(id=1), subject TEXT NOT NULL)')
        chats = old.execute('SELECT ' + FIELDS + ' FROM conversations').fetchall()
        if not chats:
            return 0
        with old:
            old.execute('INSERT OR IGNORE INTO earlier_chats VALUES (1,?)', (subject,))
        if old.execute('SELECT subject FROM earlier_chats').fetchone()[0] != subject:
            return 0
        columns = 'id,conversation_id,role,content,created,response_style,follow_ups'
        messages = old.execute('SELECT ' + columns + ' FROM messages ORDER BY rowid').fetchall()
        with self.db:
            for chat in chats:
                self.db.execute('INSERT OR IGNORE INTO conversations (' + FIELDS + ') VALUES (?,?,?,?,?,?)', chat)
                self.db.execute("INSERT OR IGNORE INTO sync_queue VALUES (?,'put',1)", (chat[0],))
            for message in messages:
                self.db.execute('INSERT OR IGNORE INTO messages (' + columns + ') VALUES (?,?,?,?,?,?,?)', message)
                self.db.execute('INSERT OR IGNORE INTO message_search VALUES (?,?,?)', (message[0], message[1], self.store.searchable(json.loads(message[3]))))
        kept_chats = {row[0] for row in self.db.execute('SELECT id FROM conversations')}
        kept_messages = {row[0] for row in self.db.execute('SELECT id FROM messages')}
        if not {chat[0] for chat in chats} <= kept_chats or not {message[0] for message in messages} <= kept_messages:
            return 0
        if self.db.execute('PRAGMA wal_checkpoint(TRUNCATE)').fetchone()[0]:
            return 0  # not all written to the main file yet; the next start finishes this
        with old:
            for table in ('message_search', 'messages', 'conversations'):
                old.execute('DELETE FROM ' + table)
        return len(chats)

    def _key_names(self):
        return list(self.vault.names()) if self.sync_keys and hasattr(self.vault, 'names') else []

    def _seed_keys(self, known_keys=None):
        """Queue keys this account's backup has never seen, such as ones saved before signing in.

        known_keys: names a browser's sealed copy says were already backed up. They are not sent again, so a key
        deleted on another computer meanwhile is removed here instead of coming back.
        """
        if not self.sync_keys:
            return
        names = self._key_names()
        with self.db:
            for name in known_keys or ():
                if isinstance(name, str) and name in names:
                    self.db.execute('INSERT OR IGNORE INTO key_known VALUES (?)', (name,))
        known = {row[0] for row in self.db.execute('SELECT name FROM key_known')}
        with self.db:
            for name in names:
                if name not in known and not _publik_key(name, self.vault.get(name)):
                    self.db.execute('INSERT OR IGNORE INTO key_queue VALUES (?,0)', (name,))

    def key_changed(self, name):
        """A key was saved or deleted on this computer; send it with the next round."""
        if self.sync_keys:
            with self.db:
                self.db.execute('INSERT INTO key_queue VALUES (?,1) ON CONFLICT(name) DO UPDATE SET revision=MAX(revision,0)+1', (name,))

    def refresh_keys(self):
        """Fetch keys changed elsewhere on the next round."""
        self.keys_pulled_at, self.keys_retry_at = 0.0, 0.0

    def unsent_keys(self) -> int:
        """Keys still to send. A key backup that never answered (an older server) is not waited for."""
        if not self.sync_keys or not self.keys_answered:
            return 0
        return sum(self.keys_rejected.get(name) != revision for name, revision in self.db.execute('SELECT name,revision FROM key_queue'))

    def backed_up_keys(self):
        """Names the backup holds with the value this copy has, nothing about them waiting to be sent."""
        if not self.sync_keys:
            return []
        return [row[0] for row in self.db.execute('SELECT name FROM key_known WHERE name NOT IN (SELECT name FROM key_queue) ORDER BY name')]

    async def _sync_keys_safely(self):
        """Keys have their own backoff: an older server without key backup never slows chat sync."""
        if not self.sync_keys or time.monotonic() < self.keys_retry_at:
            return
        try:
            failed, response = await self._sync_keys()
        except Exception as exc:  # the worker must outlive any single failure
            log.warning('Key backup failed: %s', type(exc).__name__)
            failed, response = True, None
        finally:
            self.first_key_pull.set()
        if not failed:
            self.key_delay, self.keys_retry_at = BASE_BACKOFF, 0.0
            return
        if response is not None and response.status_code in (401, 403):
            self.key_delay = MAX_BACKOFF
        else:
            self.key_delay = _retry_delay(response, self.key_delay)
        self.keys_retry_at = time.monotonic() + self.key_delay

    async def _sync_keys(self):
        """Fetch the backed-up keys first, so an older copy here never replaces a newer one unseen, then send ours."""
        if not self.keys_pulled_at:
            response = await self.client.get(ENDPOINT + KEY_PATH)
            if not response.is_success:
                return True, response  # 404/503 from an older server or a missing secret: try again later
            keys = response.json()
            if not isinstance(keys, dict):
                return True, None
            self.keys_answered = True
            self._apply_keys(keys)
            self.keys_pulled_at = time.monotonic()
        return await self._push_keys()

    def _apply_keys(self, keys):
        waiting = {row[0] for row in self.db.execute('SELECT name FROM key_queue WHERE revision>0')}
        queued = {row[0] for row in self.db.execute('SELECT name FROM key_queue')}
        known = {row[0] for row in self.db.execute('SELECT name FROM key_known')}
        for name, secret in keys.items():
            if not isinstance(name, str) or not isinstance(secret, str) or not secret or _publik_key(name, secret):
                continue
            if name in waiting:
                continue  # changed here since; ours is sent next
            if self.vault.get(name) != secret:
                self.vault.set(name, secret)
            self.mark_key(name, True)
            with self.db:
                self.db.execute('DELETE FROM key_queue WHERE name=?', (name,))
                self.db.execute('INSERT OR IGNORE INTO key_known VALUES (?)', (name,))
        for name in known - set(keys):
            if name in queued:
                continue  # saved here and not sent yet
            # Removed on another computer.
            if not _publik_key(name, self.vault.get(name)):
                try:
                    self.vault.delete(name)
                except RuntimeError as exc:
                    log.warning('A key removed elsewhere could not be removed here: %s', type(exc).__name__)
                    continue
                self.mark_key(name, False)
            with self.db:
                self.db.execute('DELETE FROM key_known WHERE name=?', (name,))

    async def _push_keys(self):
        for name, revision in self.db.execute('SELECT name,revision FROM key_queue').fetchall():
            if self.keys_rejected.get(name) == revision:
                continue
            secret = self.vault.get(name)
            if secret and _publik_key(name, secret):
                response = None  # never uploaded
            elif secret:
                response = await self.client.put(ENDPOINT + KEY_PATH, json={'name': name, 'secret': secret})
            else:
                response = await self.client.delete(ENDPOINT + KEY_PATH, params={'name': name})
            if response is not None and not response.is_success:
                if response.status_code in (400, 413, 422):
                    log.warning('A key was refused by the key backup (%s).', response.status_code)
                    self.keys_rejected[name] = revision
                    continue
                return True, response
            with self.db:
                self.db.execute('DELETE FROM key_queue WHERE name=? AND revision=?', (name, revision))
                if response is not None and secret:
                    self.db.execute('INSERT OR IGNORE INTO key_known VALUES (?)', (name,))
                elif response is not None:
                    self.db.execute('DELETE FROM key_known WHERE name=?', (name,))
            self.keys_rejected.pop(name, None)
        return False, None

    async def close(self):
        self.worker.cancel()
        await asyncio.gather(self.worker, return_exceptions=True)
        await self.client.aclose()
        self.db.close()

    async def sync(self):
        delay = BASE_BACKOFF
        while True:
            await self._sync_keys_safely()
            try:
                failed, response = await self._push_all()
            except Exception as exc:  # the worker must outlive any single failure
                log.warning('Chat sync failed: %s', type(exc).__name__)
                failed, response = True, None
            if not failed:
                delay = BASE_BACKOFF
            elif response is not None and response.status_code in (401, 403):
                delay = MAX_BACKOFF  # signed out: keep everything queued for the next session
            else:
                delay = _retry_delay(response, delay)
            await asyncio.sleep(delay)

    async def _push_all(self):
        """Upload queued chats. Returns (failed, response) when the round has to stop early."""
        queue = self.db.execute('SELECT id,op,revision FROM sync_queue').fetchall()
        for cid, op, revision in sorted(queue, key=lambda item: self.failures.get(item[0], 0)):
            if self.rejected.get(cid) == revision:
                continue
            try:
                response = await (self._push_delete(cid, revision) if op == 'delete' else self._push_chat(cid, revision))
            except (httpx.HTTPError, sqlite3.Error):
                self.failures[cid] = self.failures.get(cid, 0) + 1
                return True, None
            except Exception as exc:
                log.warning('A chat could not be prepared for upload: %s', type(exc).__name__)
                self.rejected[cid] = revision
                continue
            if response is None or response.is_success:
                self.failures.pop(cid, None)
                self.rejected.pop(cid, None)
            elif response.status_code in (400, 413, 422):
                # Retrying cannot help. The chat stays queued, so its local copy is never overwritten.
                log.warning('A chat was refused by cloud history (%s).', response.status_code)
                self.rejected[cid] = revision
            else:
                self.failures[cid] = self.failures.get(cid, 0) + 1
                return True, response
        return False, None

    def _done(self, cid, revision):
        self.db.execute('DELETE FROM sync_queue WHERE id=? AND revision=?', (cid, revision))

    def _etag(self, cid):
        row = self.db.execute('SELECT etag FROM sync_state WHERE id=?', (cid,)).fetchone()
        return row[0] if row else None

    def _set_etag(self, cid, etag):
        if etag:
            self.db.execute('INSERT OR REPLACE INTO sync_state VALUES (?,?)', (cid, etag))
        else:
            self.db.execute('DELETE FROM sync_state WHERE id=?', (cid,))

    async def _push_delete(self, cid, revision):
        response = await self.client.delete(ENDPOINT, params={'id': cid})
        if response.is_success:
            with self.db:
                self._set_etag(cid, None)
                self._done(cid, revision)
        return response

    async def _push_chat(self, cid, revision):
        row = self.db.execute('SELECT ' + FIELDS + ' FROM conversations WHERE id=?', (cid,)).fetchone()
        if not row:
            with self.db:
                self._done(cid, revision)
            return None
        # Converting images can take seconds; keep the app responsive meanwhile.
        body = await asyncio.to_thread(_pack, dict(zip(FIELDS.split(','), row)), self.store.messages(cid))
        etag = self._etag(cid)
        headers = {'Content-Type': 'application/json', **({'If-Match': etag} if etag else {})}
        response = await self.client.put(ENDPOINT, params={'id': cid}, content=body, headers=headers)
        if response.status_code == 409:
            return await self._resolve(cid)
        if response.is_success:
            with self.db:
                self._set_etag(cid, response.headers.get('ETag'))
                self._done(cid, revision)
        return response

    async def _resolve(self, cid):
        """Another device saved this chat first. Keep both sides; the next round uploads the result."""
        response = await self.client.get(ENDPOINT, params={'id': cid})
        if response.status_code == 404:
            with self.db:
                self._set_etag(cid, None)
            return None
        if not response.is_success:
            return response
        cloud_row, cloud = await asyncio.to_thread(_unpack, response.content, cid)
        if not self.store.exists(cid):
            return None  # deleted here while the cloud copy was being read
        local = self.store.messages(cid)
        local_ids, cloud_ids = [m['id'] for m in local], [m['id'] for m in cloud]
        with self.db:
            if cloud_ids[:len(local_ids)] == local_ids:
                # Only the name or a flag changed here: keep that, and add the newer messages.
                self._insert_messages(cid, cloud[len(local):], cloud_row[2])
                self.db.execute('UPDATE conversations SET updated=MAX(updated,?) WHERE id=?', (cloud_row[2], cid))
            elif local_ids[:len(cloud_ids)] != cloud_ids:
                copy = str(uuid4())
                _, title, updated, pinned, archived, _ = self.db.execute('SELECT ' + FIELDS + ' FROM conversations WHERE id=?', (cid,)).fetchone()
                self.db.execute('INSERT INTO conversations (' + FIELDS + ') VALUES (?,?,?,?,?,1)', (copy, title[:73] + ' (copy)', updated, pinned, archived))
                self._insert_messages(copy, [{**m, 'id': str(uuid4())} for m in local], updated)
                self.db.execute("INSERT INTO sync_queue VALUES(?,'put',1)", (copy,))
                self._replace(cloud_row, cloud)
                self.db.execute('DELETE FROM sync_queue WHERE id=?', (cid,))
            # Otherwise the cloud holds an earlier part of this same chat; upload over it.
            self._set_etag(cid, response.headers.get('ETag'))
        return None

    def _insert_messages(self, cid, messages, created):
        for m in messages:
            self.db.execute('INSERT INTO messages (id,conversation_id,role,content,created,response_style,follow_ups) VALUES (?,?,?,?,?,?,?)', (m['id'], cid, m['role'], json.dumps(m['content']), created, m.get('response_style'), json.dumps(m['follow_ups']) if m.get('follow_ups') else None))
            self.db.execute('INSERT INTO message_search VALUES (?,?,?)', (m['id'], cid, self.store.searchable(m['content'])))

    def _replace(self, row, messages):
        cid = row[0]
        self.db.execute('DELETE FROM message_search WHERE conversation_id=?', (cid,))
        self.db.execute('DELETE FROM messages WHERE conversation_id=?', (cid,))
        self.db.execute('INSERT OR REPLACE INTO conversations (' + FIELDS + ') VALUES (?,?,?,?,?,?)', row)
        self._insert_messages(cid, messages, row[2])

    async def listing(self):
        if self.keys_pulled_at and time.monotonic() - self.keys_pulled_at > KEY_REFRESH_SECONDS:
            self.refresh_keys()
        # Changes uploaded while the request is in flight may be missing from its answer.
        pending = dict(self.db.execute('SELECT id,op FROM sync_queue').fetchall())
        try:
            response = await self.client.get(ENDPOINT)
            response.raise_for_status()
            items = {item['id']: item for item in response.json()}
        except (httpx.HTTPError, ValueError, KeyError, TypeError):
            return self.store.conversations()
        local = {item['id']: item for item in self.store.conversations()}
        pending.update(self.db.execute('SELECT id,op FROM sync_queue').fetchall())
        for cid, op in pending.items():
            if op == 'delete':
                items.pop(cid, None)
            elif cid in local:
                items[cid] = local[cid]
        return sorted(items.values(), key=lambda item: item['updated'], reverse=True)

    def _version(self, cid):
        """Everything that shows whether a chat changed locally while a request was in flight."""
        return (
            self.db.execute('SELECT ' + FIELDS + ' FROM conversations WHERE id=?', (cid,)).fetchone(),
            self.db.execute('SELECT COUNT(*),MAX(rowid) FROM messages WHERE conversation_id=?', (cid,)).fetchone(),
            self.db.execute('SELECT op,revision FROM sync_queue WHERE id=?', (cid,)).fetchone(),
            self._etag(cid),
        )

    async def hydrate(self, cid):
        if self.db.execute('SELECT 1 FROM sync_queue WHERE id=?', (cid,)).fetchone():
            return
        before = self._version(cid)
        etag = self._etag(cid) if self.store.exists(cid) else None
        try:
            response = await self.client.get(ENDPOINT, params={'id': cid}, headers={'If-None-Match': etag} if etag else {})
            if response.status_code == 304 or self._version(cid) != before:
                return
            if response.status_code == 404:
                raise HTTPException(404, 'Conversation not found.')
            response.raise_for_status()
        except httpx.HTTPError:
            if self.store.exists(cid):
                return
            raise HTTPException(503, 'Sign in again or reconnect to restore this conversation.')
        try:
            row, messages = await asyncio.to_thread(_unpack, response.content, cid)
        except Exception as exc:
            if self.store.exists(cid):
                return
            raise HTTPException(502, 'This saved conversation could not be read.') from exc
        if self._version(cid) != before:
            return
        with self.db:
            self._replace(row, messages)
            self._set_etag(cid, response.headers.get('ETag'))
