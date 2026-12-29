"""ChemEZ in a browser: serves the app's own screens and gives each signed-in browser its own backend."""
from __future__ import annotations

import asyncio
import base64
import collections
import hashlib
import json
import os
import re
import secrets
import time
from contextlib import asynccontextmanager
from pathlib import Path
from urllib.parse import urlencode, urlparse

import httpx
from fastapi import FastAPI, HTTPException, Request
from fastapi.responses import FileResponse, JSONResponse, RedirectResponse, Response, StreamingResponse
from starlette.middleware.gzip import DEFAULT_EXCLUDED_CONTENT_TYPES, GZipMiddleware

from chemez.providers import ProviderError

from . import accounts, publik
from .seal import Seal
from .sessions import Busy, Sessions, SignedOut, profile_from
from .trial import Trial

BASE = '/chemez'
API = BASE + '/api/'
BACKEND = API + 'backend'
# Exactly what the screens use. Switching accounts and health checks stay inside the server.
ALLOWED = re.compile(r'^/(?:config(?:/(?:vision(?:/test)?|models|test))?|credentials|references/resolve|diagrams|structure/(?:3d|analysis)|conversations(?:/[^/]+(?:/(?:rewind|suggest))?)?|chat|study/.+|tutor/.+|mastery(?:/.+)?)$')
GUEST = re.compile(r'^(?:(?:GET|POST|PATCH|DELETE) /conversations(?:/[^/]+(?:/rewind)?)?|POST /(?:chat|diagrams|structure/(?:3d|analysis)|references/resolve)|GET /(?:config|study/.+|tutor/.+)|(?:GET|POST|DELETE) /mastery(?:/.+)?)$')
MAX_BODY = 24 * 1024 * 1024
COOKIE_DAYS = 90
COOKIE_ROOM = 3800  # browsers drop cookies over about 4,096 characters
RESTORE = 428  # the browser should hand back its study copy, then ask again
OPENROUTER = 'https://openrouter.ai/api/v1'
TRY_AGAIN = 'ChemEZ could not reach your account. Try again in a minute.'


class Limiter:
    """A small cap on sign-in attempts and emails, kept in memory (one server process)."""
    def __init__(self, count, seconds):
        self.count, self.seconds, self.seen = count, seconds, {}

    def check(self, *names):
        now = time.monotonic()
        if len(self.seen) > 5000:
            self.seen = {k: v for k, v in self.seen.items() if v and now - v[-1] < self.seconds}
        for name in names:
            times = self.seen.setdefault(name, collections.deque())
            while times and now - times[0] > self.seconds:
                times.popleft()
            if len(times) >= self.count:
                raise HTTPException(429, 'Too many attempts. Wait a few minutes, then try again.')
            times.append(now)


GZIP_EXCLUDED_CONTENT_TYPES = (*DEFAULT_EXCLUDED_CONTENT_TYPES, 'application/x-ndjson', 'text/event-stream')


class StreamingSafeGZipMiddleware(GZipMiddleware):
    """GZipMiddleware that never buffers or compresses NDJSON/SSE streaming responses."""
    def __init__(self, app, minimum_size: int = 1024, compresslevel: int = 9, **kwargs):
        kwargs.setdefault('exclude_content_types', GZIP_EXCLUDED_CONTENT_TYPES)
        super().__init__(app, minimum_size=minimum_size, compresslevel=compresslevel, **kwargs)


_DATA_IMAGE_URL = re.compile(r'^data:(image/(?:png|jpeg|webp|gif));base64,([A-Za-z0-9+/=\s]+)$', re.IGNORECASE)


def _normalize_trial_messages(raw_messages, raw_system):
    """Validate and convert OpenAI-style chat/multimodal messages for chemez.providers.Provider.stream."""
    if not isinstance(raw_messages, list) or not 1 <= len(raw_messages) <= 32:
        raise HTTPException(400, 'That request could not be read.')
    if raw_system is not None and (not isinstance(raw_system, str) or len(raw_system) > 80_000):
        raise HTTPException(400, 'That request could not be read.')
    system_parts = [raw_system] if isinstance(raw_system, str) and raw_system else []
    converted = []
    for item in raw_messages:
        if not isinstance(item, dict):
            raise HTTPException(400, 'That request could not be read.')
        role = item.get('role')
        if role not in ('user', 'assistant', 'system'):
            raise HTTPException(400, 'That request could not be read.')
        content = item.get('content')
        if role == 'system':
            if isinstance(content, str):
                if content:
                    system_parts.append(content)
            elif isinstance(content, list):
                pieces = [p.get('text', '') for p in content if isinstance(p, dict) and p.get('type') == 'text' and isinstance(p.get('text'), str)]
                joined = '\n'.join(pieces).strip()
                if joined:
                    system_parts.append(joined)
            else:
                raise HTTPException(400, 'That request could not be read.')
            continue
        if isinstance(content, str):
            converted.append({'role': role, 'content': content})
        elif isinstance(content, dict):
            text = content.get('text', '')
            images = content.get('images', [])
            if not isinstance(text, str) or not isinstance(images, list) or len(images) > 4:
                raise HTTPException(400, 'That request could not be read.')
            clean_images = []
            for img in images:
                if not isinstance(img, dict) or not isinstance(img.get('mime'), str) or not isinstance(img.get('data'), str):
                    raise HTTPException(400, 'That request could not be read.')
                if not img['mime'].lower().startswith('image/'):
                    raise HTTPException(400, 'That request could not be read.')
                clean_images.append({'mime': img['mime'].lower(), 'data': img['data']})
            converted.append({'role': role, 'content': {'text': text, 'images': clean_images} if clean_images else text})
        elif isinstance(content, list):
            texts, clean_images = [], []
            for part in content:
                if not isinstance(part, dict):
                    raise HTTPException(400, 'That request could not be read.')
                kind = part.get('type')
                if kind == 'text':
                    if not isinstance(part.get('text'), str):
                        raise HTTPException(400, 'That request could not be read.')
                    texts.append(part['text'])
                elif kind == 'image_url':
                    image_url = part.get('image_url')
                    url = image_url.get('url') if isinstance(image_url, dict) else image_url
                    match = _DATA_IMAGE_URL.match(url or '') if isinstance(url, str) else None
                    if not match or len(clean_images) >= 4:
                        raise HTTPException(400, 'That request could not be read.')
                    clean_images.append({'mime': match.group(1).lower(), 'data': re.sub(r'\s+', '', match.group(2))})
                else:
                    raise HTTPException(400, 'That request could not be read.')
            joined_text = '\n'.join(texts)
            converted.append({'role': role, 'content': {'text': joined_text, 'images': clean_images} if clean_images else joined_text})
        else:
            raise HTTPException(400, 'That request could not be read.')
    if not converted:
        raise HTTPException(400, 'That request could not be read.')
    return converted, '\n\n'.join(system_parts)


def create_web_app(public_url: str, files: Path, secret: str, sessions: Sessions | None = None, auth_client=None, google_ready=True, trial: Trial | None = None) -> FastAPI:
    public_url = public_url.rstrip('/')
    origin = '{0.scheme}://{0.netloc}'.format(urlparse(public_url))
    secure = origin.startswith('https://')
    sessions = sessions or Sessions()
    seal = Seal(secret)
    auth = auth_client or accounts.new_client()
    # A whole class can share one address, so only repeated tries at one email are held back tightly.
    limiter, visitors = Limiter(12, 300), Limiter(90, 300)

    @asynccontextmanager
    async def lifespan(_app):
        tidy = asyncio.create_task(sessions.tidy())
        yield
        tidy.cancel()
        await sessions.close()
        await auth.aclose()

    app = FastAPI(docs_url=None, redoc_url=None, openapi_url=None, lifespan=lifespan)
    app.add_middleware(StreamingSafeGZipMiddleware, minimum_size=1024)
    app.state.sessions = sessions

    def keep(response, name, value, days=COOKIE_DAYS, seconds=None):
        response.set_cookie(name, value, max_age=seconds or days * 86400, path=BASE, secure=secure, httponly=True, samesite='lax')

    def forget(response, *names):
        for name in names:
            response.delete_cookie(name, path=BASE, secure=secure, httponly=True, samesite='lax')

    def identity_of(request) -> dict | None:
        found = seal.open('session', request.cookies.get('chemez_session'))
        return found if isinstance(found, dict) else None

    def ai_of(request, identity):
        """The browser's saved services and keys, only if they belong to this account."""
        kept = seal.open('ai:' + identity['subject'], request.cookies.get('chemez_ai'))
        return kept if isinstance(kept, dict) else None

    def profile_of(request, identity):
        return seal.open('profile:' + identity['subject'], request.cookies.get('chemez_profile'))

    async def session_of(request):
        identity = identity_of(request)
        if not identity:
            raise HTTPException(401, 'Sign in to continue.')
        try:
            return await sessions.get(identity, ai_of(request, identity), profile_of(request, identity))
        except SignedOut:
            raise HTTPException(401, 'Your session expired. Sign in again.') from None
        except Busy:
            raise HTTPException(503, 'ChemEZ is full right now. Try again in a few minutes.') from None
        except (httpx.HTTPError, publik.PublikError):
            raise HTTPException(503, TRY_AGAIN) from None

    def sealed_identity(identity):
        text = seal.close('session', identity)
        if len(text) > COOKIE_ROOM and identity.get('jar'):
            # Only the sign-in cookie itself is needed; the rest are the service's own shortcuts.
            text = seal.close('session', {**identity, 'jar': '; '.join(pair for pair in identity['jar'].split('; ') if 'session_token' in pair.split('=')[0])})
        return text

    def sealed_ai(subject, kept):
        text = seal.close('ai:' + subject, kept)
        if len(text) > COOKIE_ROOM:
            # Unusually long keys: keep the ones in use, else none (they then last until the visit ends).
            used = [config['provider'] + ':' + (config.get('endpoint') or '') for config in (kept['chat'], kept['vision']) if config]
            for keys in ({name: key for name, key in kept['keys'].items() if name.removeprefix('vision:') in used}, {}):
                text = seal.close('ai:' + subject, {**kept, 'keys': keys})
                if len(text) <= COOKIE_ROOM:
                    break
        return text

    def update_cookies(request, response, session):
        """Give the browser anything about its sign-in or services that changed since it last asked."""
        if session.identity != identity_of(request):
            keep(response, 'chemez_session', sealed_identity(session.identity))
        kept = session.kept_settings()
        if kept != (ai_of(request, session.identity) or {'chat': None, 'vision': None, 'keys': {}}):
            keep(response, 'chemez_ai', sealed_ai(session.subject, kept))
        # Kept after signing out too, so the same person is not asked twice. Only their own sign-in can open it.
        if session.profile and session.profile != profile_of(request, session.identity):
            keep(response, 'chemez_profile', seal.close('profile:' + session.subject, session.profile))

    def account_key(subject):
        return hashlib.sha256(('folders:' + subject).encode()).hexdigest()[:24]

    def visitor(request):
        return 'from:' + (request.headers.get('x-forwarded-for', '').split(',')[0].strip() or (request.client.host if request.client else ''))

    async def body_of(request) -> dict:
        try:
            value = await request.json()
        except ValueError:
            value = None
        if not isinstance(value, dict):
            raise HTTPException(400, 'That request could not be read.')
        return value

    def signed_in(response, identity):
        response.delete_cookie('chemez_publik', path=BASE, secure=secure, httponly=True, samesite='lax')
        keep(response, 'chemez_session', sealed_identity({'id': secrets.token_urlsafe(18), **identity}))

    async def leave(request):
        """Someone signing in again, perhaps as somebody else: put the previous copy away first."""
        before = identity_of(request)
        session = before and sessions.open_sessions.get(sessions.name(before))
        if session:
            if session.app.state.busy:
                raise HTTPException(409, 'Finish the current answer before switching accounts.')
            if not await session.flush():
                raise HTTPException(503, 'Your latest chats are still being saved. Try again in a moment.')
            await sessions.drop(before)

    def home(problem=''):
        return RedirectResponse(public_url + '/' + ('?' + urlencode({'signin': problem}) if problem else ''), 303)

    @app.middleware('http')
    async def guard(request: Request, call_next):
        # Another site can make a browser send its cookies, but it cannot add this header without permission it never gets.
        if request.method not in ('GET', 'HEAD') and request.headers.get('x-chemez') != '1':
            return JSONResponse({'detail': 'Refused.'}, 403)
        response = await call_next(request)
        response.headers['X-Content-Type-Options'] = 'nosniff'
        response.headers['Referrer-Policy'] = 'no-referrer'
        response.headers['X-Frame-Options'] = 'SAMEORIGIN'
        if secure:
            response.headers['Strict-Transport-Security'] = 'max-age=31536000'
        if request.url.path.startswith(API) and 'cache-control' not in response.headers:
            response.headers['Cache-Control'] = 'no-store'
        return response

    @app.get(BASE + '/healthz')
    async def health():
        return {'ok': True}

    def signed_out_account(request, **more):
        if not trial:
            return JSONResponse({'method': None, 'google_ready': google_ready, **more})
        guest = trial.guest(request.cookies.get('chemez_trial'))
        started = sessions.name({'id': guest.name, 'method': 'guest', 'subject': 'guest:' + guest.name}) in sessions.open_sessions
        response = JSONResponse({'method': None, 'google_ready': google_ready, 'trial': {'left': trial.left(guest), 'started': started}, **more})
        keep(response, 'chemez_trial', trial.cookie(guest))
        return response

    @app.get(API + 'account')
    async def account(request: Request):
        if not request.cookies.get('chemez_session'):
            return signed_out_account(request)
        try:
            session = await session_of(request)
        except HTTPException as exc:
            if exc.status_code != 401:
                raise
            response = signed_out_account(request, expired=True)
            forget(response, 'chemez_session')
            return response
        who, profile = session.identity, session.profile
        if who['method'] == 'publik':
            asyncio.create_task(session.counter.count(sessions.http, who['key'], who.get('install', '')))
        response = JSONResponse({'method': who['method'], 'account_key': account_key(who['subject']), 'google_ready': google_ready, 'profile_complete': bool(profile),
                                 'name': (profile or {}).get('name') or who.get('name') or None, 'email': who.get('email') or None, 'restore': not session.study_ready})
        update_cookies(request, response, session)
        return response

    @app.get(API + 'study')
    async def study_get(request: Request):
        session = await session_of(request)
        if not session.study_ready:
            raise HTTPException(RESTORE, 'Restore first.')
        return {'copy': seal.close('study:' + session.subject, session.study_copy())}

    @app.put(API + 'study')
    async def study_put(request: Request):
        session, value = await session_of(request), await body_of(request)
        if value.get('account_key') != account_key(session.subject):
            raise HTTPException(409, 'Another account is signed in now. Reload the page.')
        session.restore_study(seal.open('study:' + session.subject, value.get('copy')))
        return {'ok': True}

    @app.post(API + 'sign-in')
    async def sign_in(request: Request):
        details = await body_of(request)
        visitors.check(visitor(request))
        limiter.check('email:' + str(details.get('email', '')).strip().lower()[:254])
        try:
            identity = await accounts.email_sign_in(auth, details.get('email'), details.get('password'), details.get('mode') == 'signup')
            await leave(request)
            response = JSONResponse({'ok': True})
            signed_in(response, identity)
            return response
        except accounts.SignInError as exc:
            return {'ok': False, 'message': str(exc), 'code': exc.code}
        except httpx.HTTPError:
            return {'ok': False, 'message': TRY_AGAIN}

    @app.post(API + 'reset-password')
    @app.post(API + 'verify-email')
    async def send_email(request: Request):
        details = await body_of(request)
        visitors.check(visitor(request))
        limiter.check('email:' + str(details.get('email', '')).strip().lower()[:254])
        send = accounts.reset_password if request.url.path.endswith('reset-password') else accounts.resend_confirmation
        try:
            return {'ok': True, 'message': await send(auth, details.get('email'))}
        except accounts.SignInError as exc:
            return {'ok': False, 'message': str(exc)}
        except httpx.HTTPError:
            return {'ok': False, 'message': TRY_AGAIN}

    @app.get(API + 'google')
    async def google(request: Request):
        try:
            visitors.check(visitor(request))
            url, challenge = await accounts.start_google(auth, public_url + '/api/google/finish')
        except HTTPException as exc:
            return home(exc.detail)
        except accounts.SignInError as exc:
            return home(str(exc))
        except httpx.HTTPError:
            return home(TRY_AGAIN)
        response = RedirectResponse(url, 303)
        keep(response, 'chemez_google', seal.close('google', {'challenge': challenge}), seconds=600)
        return response

    @app.get(API + 'google/finish')
    async def google_finish(request: Request, neon_auth_session_verifier: str = ''):
        challenge = (seal.open('google', request.cookies.get('chemez_google')) or {}).get('challenge')
        response = home()
        try:
            if not challenge or not neon_auth_session_verifier:
                raise accounts.SignInError('Google sign-in did not finish. Try again.')
            identity = await accounts.finish_google(auth, neon_auth_session_verifier, challenge, origin)
            await leave(request)
            signed_in(response, identity)
        except HTTPException as exc:
            response = home(exc.detail)
        except accounts.SignInError as exc:
            response = home(str(exc))
        except httpx.HTTPError:
            response = home(TRY_AGAIN)
        forget(response, 'chemez_google')
        return response

    @app.post(API + 'publik/start')
    async def publik_start(request: Request):
        """The address of Publik's own sign-in frame. The key it belongs to stays sealed in a cookie."""
        visitors.check(visitor(request))
        try:
            pending = seal.open('publik', request.cookies.get('chemez_publik'))
            found = await publik.wallet(sessions.http, pending['key']) if pending else None
            if not found:
                pending = await publik.install(sessions.http)
                found = await publik.wallet(sessions.http, pending['key'])
            claimed = bool(found) and found['claim_state'] == 'claimed'
            url = None if claimed or not found else publik.frame_url(found)
            if not claimed and not url:
                raise publik.PublikError(publik.UNREACHABLE)
        except publik.PublikError as exc:
            return {'ok': False, 'message': str(exc)}
        except httpx.HTTPError:
            return {'ok': False, 'message': publik.UNREACHABLE}
        response = JSONResponse({'ok': True, 'url': url})
        keep(response, 'chemez_publik', seal.close('publik', pending), seconds=3600)
        return response

    @app.post(API + 'publik/finish')
    async def publik_finish(request: Request):
        pending = seal.open('publik', request.cookies.get('chemez_publik'))
        try:
            found = await publik.wallet(sessions.http, pending['key']) if pending else None
        except (publik.PublikError, httpx.HTTPError):
            return {'ok': False, 'message': publik.UNREACHABLE}
        if not found or found['claim_state'] != 'claimed':
            return {'ok': False, 'code': 'CANCELLED', 'message': 'Publik sign-in did not finish. Try again.'}
        await leave(request)
        response = JSONResponse({'ok': True})
        signed_in(response, {'method': 'publik', 'subject': publik.subject(found, pending['key']), **pending})
        return response

    async def publik_session(request):
        session = await session_of(request)
        if session.identity['method'] != 'publik':
            raise HTTPException(400, 'Sign in with Publik first.')
        return session

    @app.get(API + 'publik/status')
    async def publik_status(request: Request):
        session = await session_of(request)
        mine = session.identity['method'] == 'publik'
        status = {'base_url': publik.base_url(), 'choice': 'publik' if mine else 'own_key', 'signed_in': mine, 'used_percent': None, 'plan': None}
        if mine:
            try:
                status.update(publik.usage(await publik.wallet(sessions.http, session.identity['key']) or {}))
            except (publik.PublikError, httpx.HTTPError):
                pass
        return status

    @app.post(API + 'publik/plan')
    async def publik_plan(request: Request):
        session = await publik_session(request)
        try:
            url = publik.frame_url(await publik.wallet(sessions.http, session.identity['key']) or {}, plans=True)
        except (publik.PublikError, httpx.HTTPError):
            url = None
        if not url:
            raise HTTPException(503, publik.UNREACHABLE)
        return {'url': url}

    @app.post(API + 'publik/use')
    async def publik_use(request: Request):
        session = await publik_session(request)
        await session.match_service()
        return (await session.client.get('/config')).json()

    @app.post(API + 'sign-out')
    async def sign_out(request: Request):
        identity = identity_of(request)
        if identity:
            await leave(request)
            if identity.get('jar'):
                try:
                    await accounts.sign_out(auth, identity['jar'])
                except httpx.HTTPError:
                    pass
        response = JSONResponse({'ok': True})
        forget(response, 'chemez_session', 'chemez_ai')
        return response

    @app.get(API + 'profile')
    async def profile_get(request: Request):
        return (await session_of(request)).profile

    @app.put(API + 'profile')
    async def profile_put(request: Request):
        session, value = await session_of(request), await body_of(request)
        year, this_year = value.get('birth_year'), time.gmtime().tm_year
        if type(year) is not int or not 1900 <= year <= this_year:
            return {'ok': False, 'message': f'Enter a valid 4-digit birth year (1900–{this_year}).'}
        if this_year - year < 13:
            refusal = {'ok': False, 'blocked': True, 'message': 'ChemEZ is for ages 13 and older. Nothing has been saved.'}
            if session.profile:
                return refusal
            # Someone new: keep nothing of the sign-in either.
            await sessions.drop(session.identity)
            response = JSONResponse({**refusal, 'signed_out': True})
            forget(response, 'chemez_session', 'chemez_ai', 'chemez_profile')
            return response
        profile = profile_from(value)
        if not profile or len(profile['name']) > 120 or len(profile['country']) > 60 or len(profile['consent_version']) > 40 or len(profile['consent_at']) > 40 or len(str(profile.get('school', ''))) > 160:
            return {'ok': False, 'message': 'Fill in every required field, then try again.'}
        session.profile = profile
        await session.save_profile()
        response = JSONResponse({'ok': True})
        update_cookies(request, response, session)
        return response

    @app.post(API + 'delete-chats')
    async def delete_chats(request: Request):
        session = await session_of(request)
        if session.app.state.busy:
            return {'ok': False, 'message': 'Finish the current answer first. Nothing was deleted.'}
        if session.warming:
            session.warming.cancel()
        for chat in session.cloud.store.conversations():
            await session.client.delete('/conversations/' + chat['id'])
        try:
            (await session.backup('DELETE', '/chats', timeout=30)).raise_for_status()
        except httpx.HTTPError:
            return {'ok': False, 'message': 'Your chats could not all be deleted. Try again.'}
        return {'ok': True}

    @app.post(API + 'delete-account')
    async def delete_account(request: Request):
        session = await session_of(request)
        if (await body_of(request)).get('confirm') != 'DELETE':
            return {'ok': False, 'message': 'Type DELETE to confirm account deletion.'}
        if session.app.state.busy:
            return {'ok': False, 'message': 'Finish the current answer first. Nothing was deleted.'}
        # Stop saving first, so a waiting upload cannot put a chat back after the deletion.
        (await session.client.post('/history/session', json={})).raise_for_status()
        try:
            (await session.backup('DELETE', '/account', timeout=30)).raise_for_status()
        except httpx.HTTPError:
            await session.start_backup()
            return {'ok': False, 'message': 'Your account was not completely deleted. Try again.'}
        await sessions.drop(session.identity)
        response = JSONResponse({'ok': True})
        forget(response, 'chemez_session', 'chemez_ai', 'chemez_profile')
        return response

    @app.get(API + 'openrouter')
    async def openrouter(request: Request):
        await session_of(request)
        verifier, state = secrets.token_urlsafe(48), secrets.token_urlsafe(16)
        challenge = base64.urlsafe_b64encode(hashlib.sha256(verifier.encode()).digest()).decode().rstrip('=')
        callback = public_url + '/api/openrouter/finish?' + urlencode({'state': state})
        response = RedirectResponse('https://openrouter.ai/auth?' + urlencode({'callback_url': callback, 'code_challenge': challenge, 'code_challenge_method': 'S256'}), 303)
        keep(response, 'chemez_openrouter', seal.close('openrouter', {'verifier': verifier, 'state': state}), seconds=600)
        return response

    @app.get(API + 'openrouter/finish')
    async def openrouter_finish(request: Request, code: str = '', state: str = ''):
        started, outcome = seal.open('openrouter', request.cookies.get('chemez_openrouter')) or {}, 'failed'
        settled = None
        if code and started.get('state') and secrets.compare_digest(str(started['state']).encode(), state.encode()):
            try:
                session = await session_of(request)
            except HTTPException as exc:
                return home(exc.detail)
            try:
                answer = await auth.post(OPENROUTER + '/auth/keys', json={'code': code, 'code_verifier': started.get('verifier'), 'code_challenge_method': 'S256'})
                key = answer.json().get('key') if answer.status_code == 200 else None
                if isinstance(key, str) and key:
                    saved = await session.client.put('/config', json={'provider': 'compatible', 'endpoint': OPENROUTER, 'model': 'auto', 'api_key': key})
                    outcome = 'connected' if saved.status_code == 200 else 'choose-model'
            except (httpx.HTTPError, ValueError, AttributeError):
                pass
            settled = session
        response = RedirectResponse(public_url + '/?' + urlencode({'openrouter': outcome}), 303)
        if settled:
            update_cookies(request, response, settled)
        forget(response, 'chemez_openrouter')
        return response

    @app.get(API + 'trial/status')
    async def trial_status(request: Request):
        if not trial:
            return {'available': False}
        guest = trial.guest(request.headers.get('x-trial-token'))
        return {
            'available': True,
            'left': trial.left(guest),
            'uses': trial.uses,
            'day': guest.day,
            'token': trial.cookie(guest),
        }

    @app.post(API + 'trial/complete')
    async def trial_complete(request: Request):
        if not trial:
            raise HTTPException(404, 'Not found.')
        length = request.headers.get('content-length', '')
        if length.isdigit() and int(length) > MAX_BODY:
            raise HTTPException(413, 'These images are too large to send together. Attach fewer, or smaller ones.')
        body = await body_of(request)
        messages, system_text = _normalize_trial_messages(body.get('messages'), body.get('system'))
        guest = trial.guest(request.headers.get('x-trial-token'))
        if guest.asking:
            raise HTTPException(409, 'An answer is already being generated.')
        who = visitor(request)
        refusal = trial.refusal(guest, who)
        if refusal:
            return JSONResponse(
                {
                    'detail': refusal,
                    'left': trial.left(guest),
                    'day': guest.day,
                    'token': trial.cookie(guest),
                },
                status_code=402,
            )
        trial.begin(guest)

        async def ndjson():
            try:
                async for chunk in trial.stream(guest, messages, system_text):
                    if chunk:
                        yield json.dumps({'delta': chunk}) + '\n'
                trial.finish(guest, who)
                yield json.dumps({
                    'done': True,
                    'left': trial.left(guest),
                    'day': guest.day,
                    'token': trial.cookie(guest),
                }) + '\n'
            except ProviderError as exc:
                trial.finish(guest, '')
                yield json.dumps({
                    'error': str(exc),
                    'left': trial.left(guest),
                    'day': guest.day,
                    'token': trial.cookie(guest),
                }) + '\n'
            finally:
                if guest.asking:
                    trial.finish(guest, '')

        return StreamingResponse(
            ndjson(),
            media_type='application/x-ndjson',
            headers={'Cache-Control': 'no-store, no-transform', 'X-Accel-Buffering': 'no'},
        )

    @app.api_route(API + '{rest:path}', methods=['GET', 'POST', 'PUT', 'PATCH', 'DELETE'])
    async def unknown(rest: str):
        raise HTTPException(404, 'Not found.')

    @app.get(BASE)
    async def slash():
        return RedirectResponse(public_url + '/', 308)

    @app.get('/')
    async def root():
        return RedirectResponse(public_url + '/', 307)

    files = files.resolve()

    @app.get(BASE + '/{path:path}')
    async def static(path: str):
        target = (files / path).resolve()
        if path and target.is_relative_to(files) and target.is_file():
            hashed = path.startswith('assets/')
            return FileResponse(target, headers={'Cache-Control': 'public, max-age=31536000, immutable' if hashed else 'public, max-age=3600'})
        if '.' in path.rsplit('/', 1)[-1]:
            raise HTTPException(404, 'Not found.')
        return FileResponse(files / 'web.html', headers={'Cache-Control': 'no-cache'})

    async def backend(scope, receive, send):
        """Pass a request to this browser's own backend as it is, so answers stream word by word."""
        request = Request(scope)
        path = scope['path'][len(BACKEND):]
        try:
            if scope['method'] != 'GET':
                if request.headers.get('x-chemez') != '1':
                    raise HTTPException(403, 'Refused.')
                length = request.headers.get('content-length', '0' if scope['method'] == 'DELETE' else '')
                if not length.isdigit():
                    raise HTTPException(411, 'That request could not be read.')
                if int(length) > MAX_BODY:
                    raise HTTPException(413, 'These images are too large to send together. Attach fewer, or smaller ones.')
            if '..' in path or not ALLOWED.match(path):
                raise HTTPException(404, 'Not found.')
            guest = None if identity_of(request) or not trial else trial.guest(request.cookies.get('chemez_trial'))
            asking = guest and path == '/chat'
            if guest:
                if not GUEST.match(scope['method'] + ' ' + path):
                    raise HTTPException(403, 'Sign in and connect your own AI service to use this.')
                if asking and guest.asking:
                    raise HTTPException(409, 'An answer is already being generated.')
                refusal = asking and trial.refusal(guest, visitor(request))
                if refusal:
                    raise HTTPException(402, refusal)
                if asking:
                    trial.begin(guest)
                try:
                    session = await sessions.guest(trial, guest)
                except BaseException as exc:
                    if asking:
                        trial.finish(guest, '')
                    if isinstance(exc, Busy):
                        raise HTTPException(503, 'ChemEZ is full right now. Try again in a few minutes.') from None
                    raise
            else:
                session = await session_of(request)
                if not session.study_ready:
                    raise HTTPException(RESTORE, 'Restore first.')
        except HTTPException as exc:
            await JSONResponse({'detail': exc.detail}, exc.status_code, {'Cache-Control': 'no-store'})(scope, receive, send)
            return
        kept = [(k, v) for k, v in scope['headers'] if k in (b'content-type', b'content-length', b'accept')]
        inner = {**scope, 'path': path, 'raw_path': path.encode(), 'root_path': '', 'state': {}, 'headers': [*kept, (b'host', b'chemez'), (b'authorization', b'Bearer ' + session.secret.encode())]}

        async def reply(message):
            if message['type'] == 'http.response.start':
                # x-accel-buffering and no-transform ask proxies to pass each word on at once.
                cookies = []
                if not guest:
                    changed = Response()
                    update_cookies(request, changed, session)
                    cookies = [pair for pair in changed.raw_headers if pair[0] == b'set-cookie']
                else:
                    changed = Response()
                    keep(changed, 'chemez_trial', trial.cookie(guest))
                    cookies = [pair for pair in changed.raw_headers if pair[0] == b'set-cookie']
                message = {**message, 'headers': [*message.get('headers', []), *cookies, (b'cache-control', b'no-store, no-transform'), (b'x-accel-buffering', b'no'), (b'x-content-type-options', b'nosniff')]}
            elif asking and guest.asking and not message.get('more_body'):
                trial.finish(guest, visitor(request))  # before the last byte, so the next question sees the new count
            await send(message)
        session.active += 1
        try:
            await session.app(inner, receive, reply)
        finally:
            if asking and guest.asking:
                trial.finish(guest, visitor(request))
            session.active -= 1
            session.used = time.monotonic()

    inner_app = app.build_middleware_stack

    def with_backend():
        stack = inner_app()

        async def entry(scope, receive, send):
            if scope['type'] == 'http' and scope['path'].startswith(BACKEND + '/'):
                return await backend(scope, receive, send)
            return await stack(scope, receive, send)
        return entry
    app.build_middleware_stack = with_backend
    return app


def main():
    import uvicorn
    port = int(os.environ.get('PORT', '10000'))
    public_url = os.environ.get('CHEMEZ_WEB_URL') or f'http://127.0.0.1:{port}{BASE}'
    files = Path(os.environ.get('CHEMEZ_WEB_FILES') or Path(__file__).resolve().parents[1] / 'dist-web')
    # One process: sessions are kept in memory. No access log: addresses can contain search words.
    secret = os.environ.get('CHEMEZ_WEB_SECRET', '')
    if not secret and public_url.startswith('http://127.0.0.1'):
        secret = secrets.token_hex(32)  # a local try-out: sign-ins end with the program
    uvicorn.run(create_web_app(public_url, files, secret, google_ready=os.environ.get('CHEMEZ_WEB_GOOGLE') == '1', trial=Trial.from_environment()), host=os.environ.get('HOST', '0.0.0.0'), port=port, log_level='warning', access_log=False, timeout_graceful_shutdown=25)


if __name__ == '__main__':
    main()
