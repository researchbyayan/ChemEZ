"""One running copy of ChemEZ's backend per signed-in browser.

A browser is treated as one more computer of the account: it works from a temporary local copy, and its chats go to the
account's online backup. Who a browser belongs to is read from a sealed cookie only this server can write, never from
a name the browser sends, so one person can never open another's copy.
"""
from __future__ import annotations

import asyncio
import hashlib
import json
import secrets
import shutil
import tempfile
import time
from pathlib import Path

import httpx
from fastapi import HTTPException

from chemez import app as engine
from chemez import cloud_history, processing
from chemez.providers import Provider
from chemez.storage import Credentials

from . import accounts, publik
from .net import PublicOnlyTransport
from .trial import CONFIG as TRIAL_CONFIG, MAX_GUESTS

IDLE_SECONDS = 20 * 60
MAX_SESSIONS = 20
FLUSH_SECONDS = 12
# A fresh browser waits this long for the account's backed-up keys, so it does not ask for a key it already has.
KEY_PULL_SECONDS = 8
RENEW_BEFORE = 150
RECENT_CHATS = 60
STUDY_TABLES = ('flashcards', 'quizzes', 'quiz_results', 'tutor_sessions')

# Bounded pool for concurrent RDKit depictions so one heavy diagram does not stall other visitors.
drawing = asyncio.Semaphore(2)


async def one_at_a_time(operation, payload, timeout=25):
    async with drawing:
        return await processing.process_chemistry(operation, payload, timeout=timeout)

processing._WarmWorkers.LIMIT = 2
engine.process_chemistry = one_at_a_time


class SignedOut(Exception):
    pass


class Busy(Exception):
    pass


class MemoryKeys(Credentials):
    """Keys stay in memory here; the browser holds the sealed copy."""
    def __init__(self):
        super().__init__(None)
        self.path, self.warning = None, ''


def web_provider(config, key):
    return Provider(config, key, transport=PublicOnlyTransport())


PROFILE_FIELDS = ('name', 'birth_year', 'country', 'school', 'level', 'consent_version', 'consent_at', 'updates_opt_in')


def profile_from(value) -> dict | None:
    """A finished About you, or None. An older backup service answers the profile address with a list of chats."""
    if not isinstance(value, dict):
        return None
    texts = [value.get(name) for name in ('name', 'country', 'consent_version', 'consent_at')]
    if type(value.get('birth_year')) is not int or value.get('level') not in ('school', 'undergraduate', 'graduate') or not all(isinstance(text, str) and text.strip() for text in texts):
        return None
    return {name: value[name] for name in PROFILE_FIELDS if value.get(name) is not None}


class Session:
    def __init__(self, identity, http, provider_factory=web_provider):
        self.identity, self.http = dict(identity), http
        self.token, self.expires = (identity['key'], float('inf')) if identity['method'] == 'publik' else ('', 0)
        self.directory = Path(tempfile.mkdtemp(prefix='chemez-web-'))
        self.secret, self.vault = secrets.token_hex(32), MemoryKeys()
        self.app = engine.create_app(self.directory, self.secret, self.vault, provider_factory)
        self.settings = self.app.state.store  # chats move to the account's own store below; settings stay here
        self.used, self.active, self.profile = time.monotonic(), 0, None
        self.study_ready = False  # true once the browser has handed back its study copy
        self.backed_up = []  # key names the browser's sealed copy says the account's backup already holds
        self.renewing, self.counter, self.warming = asyncio.Lock(), publik.Counter(), None
        self.client = httpx.AsyncClient(transport=httpx.ASGITransport(app=self.app), base_url='http://chemez', timeout=None,
                                        headers={'Authorization': 'Bearer ' + self.secret})

    @property
    def cloud(self):
        return self.app.state.cloud

    @property
    def subject(self):
        return self.identity['subject']

    async def backup(self, method, path, **options):
        return await self.http.request(method, cloud_history.ENDPOINT.rstrip('/') + path, headers={'Authorization': 'Bearer ' + self.token, 'Cache-Control': 'no-store'}, **options)

    async def save_profile(self) -> bool:
        """Put About you in the online backup. The browser keeps its own copy, so a refusal here is not the person's problem."""
        email = self.identity.get('email')
        try:
            return (await self.backup('PUT', '/profile', json={**self.profile, **({'email': email} if email else {})})).is_success
        except httpx.HTTPError:
            return False

    async def open(self, settings, kept_profile=None):
        await self.renew()
        found = await self.backup('GET', '/profile')
        if found.status_code == 401:
            raise SignedOut
        if found.status_code != 404:
            found.raise_for_status()
            self.profile = profile_from(found.json())
        if not self.profile and profile_from(kept_profile):
            self.profile = profile_from(kept_profile)
            await self.save_profile()
        self.restore_settings(settings)
        await self.start_backup()
        await self.match_service()
        self.warming = asyncio.create_task(self.warm())

    async def start_backup(self):
        (await self.client.post('/history/session', json={'subject': self.subject, 'token': self.token, 'known_keys': self.backed_up})).raise_for_status()
        if self.cloud:
            try:
                await asyncio.wait_for(self.cloud.first_key_pull.wait(), KEY_PULL_SECONDS)
            except asyncio.TimeoutError:
                pass  # the keys arrive a little later; the browser keeps its own copy meanwhile

    async def match_service(self):
        """Someone signed in with Publik uses Publik's AI; their chosen Publik model is kept."""
        if self.identity['method'] != 'publik':
            return
        now = self.settings.config(1) or {}
        model = now['model'] if now.get('endpoint') == publik.base_url() else publik.MODEL
        (await self.client.put('/config', json={'provider': 'compatible', 'endpoint': publik.base_url(), 'model': model, 'api_key': self.identity['key']})).raise_for_status()

    async def warm(self):
        """Fetch recent chats lazily in small bounded batches, yielding while active turns run."""
        try:
            chats = (await self.cloud.listing())[:RECENT_CHATS]
            missing = [chat['id'] for chat in chats if not self.cloud.store.exists(chat['id'])]
            if not missing:
                return
            sem = asyncio.Semaphore(4)

            async def hydrate_one(cid):
                while self.app.state.busy:
                    await asyncio.sleep(0.1)
                async with sem:
                    if not self.cloud.store.exists(cid):
                        try:
                            await self.cloud.hydrate(cid)
                        except HTTPException:
                            pass

            # Hydrate in small waves of newest chats first so cold open stays responsive.
            batch_size = 8
            for start in range(0, len(missing), batch_size):
                while self.app.state.busy:
                    await asyncio.sleep(0.1)
                wave = missing[start:start + batch_size]
                await asyncio.gather(*(hydrate_one(cid) for cid in wave), return_exceptions=True)
                if start + batch_size < len(missing):
                    await asyncio.sleep(0.05)
        except Exception:
            pass  # chats still open one by one when they are chosen

    async def renew(self):
        """Google and email sign-ins last 15 minutes at a time; ask for the next stretch before this one ends."""
        if self.expires - time.time() > RENEW_BEFORE:
            return
        async with self.renewing:
            if self.expires - time.time() > RENEW_BEFORE:
                return
            try:
                token, jar, said = await accounts.session_token(self.http, self.identity['jar'])
            except accounts.SignInError as exc:
                raise SignedOut from exc
            if said['sub'].lower() != self.subject:
                raise SignedOut
            self.token, self.expires, self.identity['jar'] = token, float(said.get('exp') or time.time() + 900), jar
            if self.cloud:
                self.cloud.client.headers['Authorization'] = 'Bearer ' + token

    # What the browser keeps, sealed: the chosen services and their keys.
    def kept_settings(self) -> dict:
        mine = {name: key for name, key in self.vault.session.items() if not name.endswith(publik.base_url())}
        kept = {'chat': self.settings.config(1), 'vision': self.settings.config(2), 'keys': mine}
        backed_up = [name for name in (self.cloud.backed_up_keys() if self.cloud else self.backed_up) if name in mine]
        return {**kept, 'backed_up': backed_up} if backed_up else kept

    def restore_settings(self, kept):
        kept = kept or {}
        for slot, name in ((1, 'chat'), (2, 'vision')):
            if kept.get(name):
                self.settings.save_config(kept[name], slot)
        keys = kept.get('keys') if isinstance(kept.get('keys'), dict) else {}
        self.vault.session.update(keys)
        self.settings.save_config(sorted(keys), 3)
        # Keys the backup already had are not sent again: if one was deleted elsewhere since, it goes here too.
        backed_up = kept.get('backed_up') if isinstance(kept.get('backed_up'), list) else []
        self.backed_up = [name for name in backed_up if isinstance(name, str) and name in keys]

    # Flashcards, quizzes, results and Guide Me sessions: also kept by the browser, sealed.
    def study_copy(self) -> dict:
        copy = {}
        for table in STUDY_TABLES:
            rows = self.app.state.store.db.execute('SELECT * FROM ' + table)
            copy[table] = [dict(zip([column[0] for column in rows.description], row)) for row in rows]
        return copy

    def restore_study(self, copy):
        if self.study_ready:
            return
        db = self.app.state.store.db
        with db:
            for table in STUDY_TABLES:
                known = [row[1] for row in db.execute(f'PRAGMA table_info({table})')]
                for item in (copy or {}).get(table, []):
                    names = [name for name in known if name in item]
                    db.execute(f"INSERT OR IGNORE INTO {table} ({','.join(names)}) VALUES ({','.join('?' * len(names))})", [item[name] for name in names])
        self.study_ready = True

    def unsaved(self) -> int:
        cloud = self.cloud
        if not cloud:
            return 0
        # Anything the backup refused (too large) stays queued for good, so it is not waited for. Keys count too,
        # so signing out waits for a key saved a moment earlier.
        return sum(cloud.rejected.get(cid) != revision for cid, revision in cloud.db.execute('SELECT id,revision FROM sync_queue')) + cloud.unsent_keys()

    async def flush(self, limit=FLUSH_SECONDS) -> bool:
        until = time.monotonic() + limit
        while self.unsaved():
            if time.monotonic() > until:
                return False
            await asyncio.sleep(0.1)
        return True

    async def close(self):
        if self.warming:
            self.warming.cancel()
            await asyncio.gather(self.warming, return_exceptions=True)
        if self.cloud:
            await self.cloud.close()
        await self.client.aclose()
        self.settings.db.close()
        shutil.rmtree(self.directory, ignore_errors=True)


class Sessions:
    def __init__(self, provider_factory=web_provider):
        self.open_sessions: dict[str, Session] = {}
        self.locks: dict[str, asyncio.Lock] = {}
        self.provider_factory = provider_factory
        self.http = httpx.AsyncClient(timeout=httpx.Timeout(20, connect=6), follow_redirects=False)

    @staticmethod
    def name(identity):
        return hashlib.sha256(json.dumps([identity.get('id', ''), identity['subject']]).encode()).hexdigest()

    async def get(self, identity, settings=None, profile=None) -> Session:
        name = self.name(identity)
        async with self.locks.setdefault(name, asyncio.Lock()):
            session = self.open_sessions.get(name)
            if session is None:
                await self.make_room()
                session = Session(identity, self.http, self.provider_factory)
                try:
                    await session.open(settings, profile)
                except BaseException:
                    await session.close()
                    self.locks.pop(name, None)
                    raise
                self.open_sessions[name] = session
            else:
                try:
                    if session.identity.get('method') != 'guest':
                        await session.renew()
                except SignedOut:
                    await self.drop(identity)
                    raise
                except httpx.HTTPError:
                    pass  # chats wait in the queue until the sign-in service answers again
            session.used = time.monotonic()
            return session

    async def guest(self, trial, person) -> Session:
        """A temporary copy for someone trying ChemEZ without an account. Nothing in it is saved online."""
        identity = {'id': person.name, 'method': 'guest', 'subject': 'guest:' + person.name}
        name = self.name(identity)
        async with self.locks.setdefault(name, asyncio.Lock()):
            session = self.open_sessions.get(name)
            if session is None:
                guests = [item for item in self.open_sessions.values() if item.identity.get('method') == 'guest']
                if len(guests) >= MAX_GUESTS:
                    oldest = min(guests, key=lambda item: item.used)
                    if time.monotonic() - oldest.used < 60 or not await self._retire(oldest):
                        self.locks.pop(name, None)
                        raise Busy
                await self.make_room()
                session = Session(identity, self.http, trial.provider_for(person))
                try:
                    session.study_ready = True
                    (await session.client.put('/config', json=TRIAL_CONFIG)).raise_for_status()
                except BaseException:
                    await session.close()
                    self.locks.pop(name, None)
                    raise
                self.open_sessions[name] = session
            session.used = time.monotonic()
            return session

    async def drop(self, identity):
        name = self.name(identity)
        session = self.open_sessions.pop(name, None)
        self.locks.pop(name, None)
        if session:
            await session.close()

    async def _retire(self, session) -> bool:
        """Close a copy nobody is using, once its chats are saved online."""
        if session.active or session.app.state.busy or not await session.flush():
            return False
        if session.active or session.app.state.busy or session.unsaved():
            return False
        await self.drop(session.identity)
        return True

    async def make_room(self):
        if len(self.open_sessions) < MAX_SESSIONS:
            return
        for session in sorted(self.open_sessions.values(), key=lambda item: item.used):
            if time.monotonic() - session.used > 60 and await self._retire(session):
                return
        raise Busy

    async def tidy(self):
        while True:
            await asyncio.sleep(60)
            for session in list(self.open_sessions.values()):
                try:
                    if session.identity.get('method') != 'guest':
                        await session.renew()
                    if time.monotonic() - session.used > IDLE_SECONDS:
                        await self._retire(session)
                    elif session.identity['method'] == 'publik':
                        await session.counter.count(self.http, session.identity['key'], session.identity.get('install', ''))
                except Exception:
                    pass  # tried again next minute

    async def close(self):
        sessions = list(self.open_sessions.values())
        await asyncio.gather(*(session.flush(20) for session in sessions), return_exceptions=True)
        await asyncio.gather(*(session.close() for session in sessions), return_exceptions=True)
        self.open_sessions.clear()
        await self.http.aclose()
