"""Pretend sign-in, backup and AI services, so the web version can be tested without anybody's real account.

Run `python -m web.tests.fakes` for a complete local copy on http://127.0.0.1:4310/chemez/
(build the screens for it first with CHEMEZ_WEB_FRAMES=http://127.0.0.1:4311 npm run build:web).
Any email signs in with the password "practice-password".
"""
import asyncio
import base64
import gzip
import json
import os
import secrets
import socket
import threading
import time
from pathlib import Path
from uuid import NAMESPACE_URL, uuid5

import uvicorn
from fastapi import FastAPI, Request
from fastapi.responses import HTMLResponse, JSONResponse, Response

PASSWORD = 'practice-password'


def claims(token):
    return json.loads(base64.urlsafe_b64decode(token.split('.')[1] + '=='))


class Backup:
    """The parts of cloud/history that ChemEZ uses, kept in memory."""
    def __init__(self, publik=None):
        self.accounts, self.down = {}, False
        self.app = app = FastAPI()

        @app.middleware('http')
        async def who(request: Request, call_next):
            token = request.headers.get('authorization', '')[7:]
            if self.down:
                return JSONResponse({}, 503)
            if token.startswith('pk_'):
                owner = publik.people.get(token) if publik else None
            else:
                owner = claims(token)['sub'] if token.count('.') == 2 and claims(token)['exp'] > time.time() else None
            if not owner:
                return JSONResponse({}, 401)
            request.state.owner = owner
            request.state.space = self.accounts.setdefault(owner, {'profile': None, 'chats': {}})
            request.state.space.setdefault('keys', {})
            return await call_next(request)

        @app.get('/profile')
        async def profile(request: Request):
            return request.state.space['profile'] or JSONResponse({}, 404)

        @app.put('/profile')
        async def save_profile(request: Request):
            request.state.space['profile'] = await request.json()
            return {'ok': True}

        @app.delete('/chats')
        async def drop_chats(request: Request):
            request.state.space['chats'].clear()
            return Response(status_code=204)

        @app.delete('/account')
        async def drop_account(request: Request):
            self.accounts.pop(request.state.owner, None)
            return Response(status_code=204)

        @app.get('/key-backup')
        async def keys(request: Request):
            return request.state.space['keys']

        @app.put('/key-backup')
        async def save_key(request: Request):
            body = await request.json()
            request.state.space['keys'][body['name']] = body['secret']
            return Response(status_code=204)

        @app.delete('/key-backup')
        async def drop_key(request: Request, name: str):
            request.state.space['keys'].pop(name, None)
            return Response(status_code=204)

        @app.get('/')
        async def chats(request: Request, id: str = ''):
            held = request.state.space['chats']
            if not id:
                return [{k: chat['conversation'][k] for k in ('id', 'title', 'updated', 'pinned', 'archived')} for chat in held.values()]
            if id not in held:
                return JSONResponse({}, 404)
            return Response(gzip.compress(json.dumps(held[id]).encode()), headers={'ETag': '"1"'})

        @app.put('/')
        async def save_chat(request: Request, id: str):
            request.state.space['chats'][id] = await request.json()
            return Response(status_code=204, headers={'ETag': '"1"'})

        @app.delete('/')
        async def drop_chat(request: Request, id: str):
            request.state.space['chats'].pop(id, None)
            return Response(status_code=204)


class FakePublik:
    """Publik's installs, wallet, sign-in frame and usage counting. Pressing the frame's button signs in as a new person."""
    def __init__(self):
        self.people, self.keys, self.installs, self.events = {}, {}, [], []
        self.app = app = FastAPI()

        @app.post('/api/v1/installs')
        async def install(request: Request):
            value = await request.json()
            if value['app_token'] != 'pat_pretend' or value['os'] != 'web':
                return JSONResponse({'error': {'type': 'invalid_app_token'}}, 401)
            key, code = 'pk_' + secrets.token_hex(8), secrets.token_hex(6)
            self.keys[code] = key
            self.installs.append(value)
            return JSONResponse({'key': key}, 201)

        @app.get('/api/v1/wallet')
        async def wallet(request: Request):
            key = request.headers.get('authorization', '')[7:]
            code = next((code for code, held in self.keys.items() if held == key), None)
            if not code:
                return JSONResponse({'error': {'type': 'install_revoked'}}, 401)
            here = str(request.base_url).rstrip('/')
            if key not in self.people:
                return {'claim_state': 'unclaimed', 'embed_url': f'{here}/embed/claim/{code}'}
            return {'claim_state': 'claimed', 'account': {'handle': 'person-' + code}, 'balance_micros': 1234567, 'used_percent': 25, 'plan': {'kind': 'plan', 'label': 'Starter'}, 'plan_embed_url': f'{here}/embed/plan/{code}'}

        @app.post('/api/v1/telemetry')
        async def telemetry(request: Request):
            self.events.append(await request.json())
            return {}

        @app.get('/embed/{kind}/{code}')
        async def frame(kind: str, code: str):
            return HTMLResponse(f"""<!doctype html><title>Pretend Publik</title><h1>Pretend Publik {kind}</h1><button id="go">Continue</button>
<script>document.getElementById('go').onclick=async()=>{{await fetch('/claim/{code}',{{method:'POST'}});parent.postMessage({{source:'publik',type:'done',signed_in:true}},'*')}}</script>""")

        @app.post('/claim/{code}')
        async def claim(code: str):
            self.people[self.keys[code]] = 'publik:person-' + code
            return {}


def fake_auth(lifetime=900):
    app = FastAPI()
    app.state.ended = False
    app.state.lifetime = lifetime

    @app.post('/sign-in/email')
    @app.post('/sign-up/email')
    async def sign_in(request: Request):
        value = await request.json()
        if value['password'] != PASSWORD:
            return JSONResponse({'code': 'INVALID_EMAIL_OR_PASSWORD'}, 401)
        response = JSONResponse({'user': {'email': value['email'], 'name': value['email'].split('@')[0].title()}})
        response.set_cookie('session', base64.urlsafe_b64encode(value['email'].encode()).decode().rstrip('='))
        return response

    @app.get('/token')
    async def token(request: Request):
        if app.state.ended:
            return JSONResponse({}, 401)
        email = base64.urlsafe_b64decode(request.cookies['session'] + '==').decode()
        payload = json.dumps({'sub': str(uuid5(NAMESPACE_URL, email)), 'email': email, 'exp': time.time() + app.state.lifetime}).encode()
        return {'token': 'e30.' + base64.urlsafe_b64encode(payload).decode().rstrip('=') + '.sig'}

    @app.post('/sign-out')
    async def sign_out():
        return {}

    @app.post('/sign-in/social')
    async def social(request: Request):
        value = await request.json()
        response = JSONResponse({'url': 'https://accounts.example/start?back=' + value['callbackURL']})
        response.set_cookie('challenge', 'c1')
        return response

    @app.get('/get-session')
    async def finish(request: Request, neon_auth_session_verifier: str):
        if request.cookies.get('challenge') != 'c1' or neon_auth_session_verifier != 'v1':
            return JSONResponse({}, 401)
        response = JSONResponse({})
        response.set_cookie('session', base64.urlsafe_b64encode(b'google@example.com').decode().rstrip('='))
        return response
    return app


class FakeProvider:
    """Answers in small pieces with a pause between them, like a real service."""
    keys_seen = []

    def __init__(self, config, key):
        self.config, self.key = config, key
        FakeProvider.keys_seen.append(key)

    def image_support(self):
        return 'supported'

    async def models(self):
        return [{'id': 'pretend-model', 'label': 'Pretend Model'}]

    async def stream(self, messages, *_args, **_options):
        said = messages[-1]['content']
        said = said.get('text', '') if isinstance(said, dict) else str(said)
        text = json.dumps({'blocks': [
            {'type': 'markdown', 'text': f'**Aspirin is an ester.** You asked: {said[:80]} It is made from salicylic acid.'},
            {'type': 'molecule', 'smiles': 'CC(=O)Oc1ccccc1C(=O)O', 'label': 'Aspirin'}]})
        for start in range(0, len(text), 40):
            await asyncio.sleep(0.05)
            yield text[start:start + 40]


def serve(app, port=0):
    sock = socket.socket()
    sock.setsockopt(socket.SOL_SOCKET, socket.SO_REUSEADDR, 1)
    sock.bind(('127.0.0.1', port))
    server = uvicorn.Server(uvicorn.Config(app, log_level='error', access_log=False, timeout_graceful_shutdown=2))
    thread = threading.Thread(target=server.run, kwargs={'sockets': [sock]}, daemon=True)
    thread.start()
    while not server.started:
        time.sleep(0.02)
    server.address = f'http://127.0.0.1:{sock.getsockname()[1]}'
    server.finish = lambda: (setattr(server, 'should_exit', True), thread.join(30))
    return server


if __name__ == '__main__':
    import sys
    sys.path.insert(0, str(Path(__file__).resolve().parents[2] / 'core/backend'))
    from chemez import cloud_history
    pretend = FakePublik()
    os.environ['PUBLIK_ORIGIN'], os.environ['PUBLIK_APP_TOKEN'] = serve(pretend.app, 4311).address, 'pat_pretend'
    os.environ['CHEMEZ_NEON_AUTH_BASE_URL'] = serve(fake_auth()).address
    cloud_history.ENDPOINT = serve(Backup(pretend).app).address + '/'
    from web.server import create_web_app
    from web.sessions import Sessions
    port = int(os.environ.get('PORT', '4310'))
    uvicorn.run(create_web_app(f'http://127.0.0.1:{port}/chemez', Path(__file__).resolve().parents[2] / 'dist-web', 'pretend-secret-' * 3, Sessions(FakeProvider)), host='127.0.0.1', port=port, log_level='warning')
