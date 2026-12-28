"""Sign in with Publik on the web, following https://publikhq.com/sdk/publik.server.ts.md.

The browser only ever sees the address of Publik's own sign-in frame. The person's Publik key stays on the server.
Money amounts are never passed on: only how much of the plan is used, as a percentage.
"""
from __future__ import annotations

import hashlib
import json
import os
import time
from pathlib import Path
from urllib.parse import urlparse
from uuid import uuid4

import httpx

APP_SLUG = 'chemez'
ORIGIN = os.environ.get('PUBLIK_ORIGIN', 'https://publikhq.com').rstrip('/')  # PUBLIK_ORIGIN: tests only
MODEL = 'publik-balanced'
ACTIVE_EVERY = 30 * 60
UNREACHABLE = 'Publik could not be reached. Try again in a minute.'

TOKEN_FILE = Path(__file__).parents[1] / 'publik-app-token.txt'


def base_url():
    return ORIGIN + '/api/v1'


def app_version() -> str:
    try:
        return json.loads((Path(__file__).resolve().parents[1] / 'package.json').read_text())['version']
    except (OSError, ValueError, KeyError):
        return '0.0.0'


class PublikError(Exception):
    pass


def app_token() -> str:
    """The app's own token, from the same public file the desktop app ships."""
    given = os.environ.get('PUBLIK_APP_TOKEN', '').strip()
    if given or not TOKEN_FILE.is_file():
        return given
    return TOKEN_FILE.read_text(encoding='utf-8').strip()


def ready() -> bool:
    return app_token().startswith('pat_')


def _body(response) -> dict:
    try:
        value = response.json()
    except ValueError:
        value = {}
    return value if isinstance(value, dict) else {}


async def install(client) -> dict:
    """A new Publik install for one browser: {'key', 'install'}."""
    if not ready():
        raise PublikError('Publik sign-in is not set up on this website yet. Use Google or your email address instead.')
    install_id = str(uuid4())
    response = await client.post(base_url() + '/installs', json={
        'app_token': app_token(), 'app_slug': APP_SLUG, 'app_version': app_version(), 'os': 'web',
        'install_id': install_id, 'disclosure_version': 1, 'dialects': ['chat_completions']})
    key = _body(response).get('key')
    if response.status_code != 201 or not isinstance(key, str) or not key.startswith('pk_'):
        raise PublikError(UNREACHABLE)
    return {'key': key, 'install': install_id}


async def wallet(client, key) -> dict | None:
    """What Publik says about this key; None when Publik has ended it."""
    response = await client.get(base_url() + '/wallet', headers={'Authorization': 'Bearer ' + key, 'Cache-Control': 'no-store'})
    body = _body(response)
    if response.status_code == 200 and isinstance(body.get('claim_state'), str):
        return body
    if response.status_code in (401, 403) and body.get('error'):
        return None
    raise PublikError(UNREACHABLE)


def frame_url(found: dict, plans=False) -> str | None:
    """Publik's page to show in a frame: never an address outside Publik."""
    for name, start in ((('plan_embed_url', '/embed/plan/'),) if plans else ()) + (('embed_url', '/embed/claim/'),):
        url = urlparse(str(found.get(name) or ''))
        if f'{url.scheme}://{url.netloc}' == ORIGIN and url.path.startswith(start):
            return url.geturl()
    return None


def handle_of(found: dict) -> str:
    account = found.get('account')
    handle = account.get('handle') if isinstance(account, dict) else None
    return handle.strip() if isinstance(handle, str) else ''


def subject(found: dict, key: str) -> str:
    """The same account name the desktop app and the backup service work out."""
    handle = handle_of(found).lower()
    source = 'handle:' + handle if handle else 'key:' + hashlib.sha256(key.encode()).hexdigest()
    return 'publik-' + hashlib.sha256(source.encode()).hexdigest()[:32]


def usage(found: dict) -> dict:
    used, left, plan = found.get('used_percent'), found.get('prepaid_remaining_percent'), found.get('plan')
    percent = used if isinstance(used, (int, float)) else 100 - left if isinstance(left, (int, float)) else None
    return {'used_percent': percent, 'plan': plan.get('label') if isinstance(plan, dict) else None}


class Counter:
    """Publik counts how many signed-in people use an app: opened, then still active every half hour. Nothing else is sent."""
    def __init__(self):
        self.last = None

    async def count(self, client, key, install_id):
        if os.environ.get('DO_NOT_TRACK', '0').lower() not in ('', '0', 'false') or os.environ.get('PUBLIK_TELEMETRY', '').lower() in ('0', 'false', 'off'):
            return
        now = time.monotonic()
        if self.last is not None and now - self.last < ACTIVE_EVERY:
            return
        event, self.last = 'app_opened' if self.last is None else 'active_session', now
        try:
            await client.post(base_url() + '/telemetry', headers={'Authorization': 'Bearer ' + key},
                              json={'v': 1, 'app': APP_SLUG, 'install_id': install_id, 'event': event, 'app_version': app_version(), 'os': 'web'})
        except httpx.HTTPError:
            pass
