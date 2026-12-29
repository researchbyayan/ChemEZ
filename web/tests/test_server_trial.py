import base64
import json

import httpx
import pytest

from chemez.providers import ProviderError
from web.server import create_web_app
from web.sessions import Sessions
from web.tests.fakes import serve
from web.trial import USED_UP, Trial

SECRET = 'trial-server-test-secret-' * 2
ONE_PIXEL_PNG = base64.b64encode(
    b'\x89PNG\r\n\x1a\n\x00\x00\x00\rIHDR\x00\x00\x00\x01\x00\x00\x00\x01\x08\x06'
    b'\x00\x00\x00\x1f\x15c4\x00\x00\x00\rIDATx\x9cc\xf8\xcf\xc0\xf0\x1f\x00\x05'
    b'\x00\x01\xff\x89\x99=\x1d\x00\x00\x00\x00IEND\xaeB`\x82'
).decode()
CHAT_KEY_1 = 'sk-test-trial-chat-secret-one'
CHAT_KEY_2 = 'sk-test-trial-chat-secret-two'
IMAGE_KEY_1 = 'sk-test-trial-image-secret-one'


class FakeTrialProvider:
    asked = []
    broken = set()

    def __init__(self, config, key, transport=None):
        self.config = config
        self.key = key

    async def stream(self, messages, system=None):
        model = self.config['model']
        self.asked.append((self.config['endpoint'], model, self.key))
        if model in self.broken:
            raise ProviderError('rate limited')
        yield json.dumps({'blocks': [{'type': 'markdown', 'text': 'A polar covalent molecule.'}]})


def make_trial(uses=5, broken=()):
    FakeTrialProvider.asked = []
    FakeTrialProvider.broken = set(broken)
    return Trial(
        {
            'TRIAL_CHAT_1': f'https://integrate.api.nvidia.com/v1|nvidia/chat-one|{CHAT_KEY_1}',
            'TRIAL_CHAT_2': f'https://integrate.api.nvidia.com/v1|deepseek-ai/chat-two|{CHAT_KEY_2}',
            'TRIAL_IMAGE_1': f'https://integrate.api.nvidia.com/v1|meta/vision-one|{IMAGE_KEY_1}',
            'TRIAL_USES': str(uses),
            'TRIAL_DAILY_MAX': '50',
        },
        provider=FakeTrialProvider,
    )


@pytest.fixture
def trial_server(tmp_path):
    (tmp_path / 'web.html').write_text('<title>ChemEZ</title>')
    (tmp_path / 'assets').mkdir()
    servers = []
    clients = []

    def start(uses=5, broken=()):
        trial = make_trial(uses=uses, broken=broken)
        app = create_web_app(
            'http://127.0.0.1/chemez',
            tmp_path,
            SECRET,
            Sessions(),
            trial=trial,
        )
        server = serve(app)
        servers.append(server)
        client = httpx.Client(
            base_url=server.address + '/chemez/api/',
            headers={'x-chemez': '1'},
            timeout=30,
        )
        clients.append(client)
        return client, trial, app

    yield start
    for client in clients:
        client.close()
    for server in servers:
        server.finish()


def ask(client, text='What is water?', images=None):
    payload = {'text': text, 'images': images or [], 'conversation_id': None}
    with client.stream('POST', 'backend/chat', json=payload) as response:
        body = response.read().decode()
        return response.status_code, body, response.headers


def parse_events(body):
    return [json.loads(line) for line in body.splitlines() if line.strip()]


def test_signed_out_account_starts_trial_and_sets_signed_cookie(trial_server):
    client, _trial, _app = trial_server(uses=5)
    response = client.get('account')
    assert response.status_code == 200
    assert response.json()['method'] is None
    assert response.json()['trial'] == {'left': 5, 'started': False}

    cookies = response.headers.get_list('set-cookie')
    trial_cookie = next((c for c in cookies if c.startswith('chemez_trial=')), '')
    assert trial_cookie
    assert 'HttpOnly' in trial_cookie and 'SameSite=lax' in trial_cookie and 'Path=/chemez' in trial_cookie

    value = client.cookies.get('chemez_trial')
    parts = value.split('.')
    assert len(parts) == 4 and parts[1] == '0' and len(parts[2]) == 10


def test_guest_chat_cycles_failover_and_hides_real_keys(trial_server):
    client, _trial, _app = trial_server(uses=5, broken=('nvidia/chat-one',))

    status, body, _headers = ask(client, 'What is water?')
    assert status == 200, body
    events = parse_events(body)
    assert any('polar covalent' in json.dumps(ev) for ev in events)
    assert any(ev.get('type') == 'done' for ev in events)
    assert FakeTrialProvider.asked == [
        ('https://integrate.api.nvidia.com/v1', 'nvidia/chat-one', CHAT_KEY_1),
        ('https://integrate.api.nvidia.com/v1', 'deepseek-ai/chat-two', CHAT_KEY_2),
    ]

    account = client.get('account')
    config = client.get('backend/config')
    assert account.status_code == 200
    assert config.status_code == 200
    assert account.json()['trial'] == {'left': 4, 'started': True}

    exposed = account.text + config.text + str(client.cookies)
    for real_key in (CHAT_KEY_1, CHAT_KEY_2, IMAGE_KEY_1):
        assert real_key not in exposed


def test_exhausted_trial_returns_402_and_keeps_conversations_readable(trial_server):
    client, _trial, _app = trial_server(uses=1)

    status, body, _headers = ask(client, 'What is water?')
    assert status == 200, body
    assert client.get('account').json()['trial']['left'] == 0

    status2, body2, _headers2 = ask(client, 'One more question?')
    assert status2 == 402
    detail = json.loads(body2)['detail']
    assert detail == USED_UP and 'Sign in' in detail

    convs = client.get('backend/conversations')
    assert convs.status_code == 200
    assert len(convs.json()) >= 1


def test_guest_forbidden_from_mutating_config_and_credentials(trial_server):
    client, _trial, _app = trial_server(uses=5)

    for method, path, payload in (
        ('PUT', 'backend/config', {'provider': 'openai', 'model': 'gpt-4o', 'api_key': 'sk-evil'}),
        ('DELETE', 'backend/credentials', None),
        ('PUT', 'backend/config/vision', {'provider': 'openai', 'model': 'gpt-4o', 'api_key': 'sk-evil'}),
    ):
        resp = client.request(method, path, **({'json': payload} if payload is not None else {}))
        assert resp.status_code == 403, f'{method} {path} returned {resp.status_code}'


def test_guest_image_chat_routes_to_trial_image_slot(trial_server):
    client, _trial, _app = trial_server(uses=5)

    image = {'name': 'dot.png', 'mime': 'image/png', 'data': ONE_PIXEL_PNG}
    status, body, _headers = ask(client, 'What is in this image?', images=[image])
    assert status == 200, body
    assert FakeTrialProvider.asked == [
        ('https://integrate.api.nvidia.com/v1', 'meta/vision-one', IMAGE_KEY_1),
    ]


def test_desktop_trial_status_and_complete_endpoints(trial_server):
    client, _trial, _app = trial_server(uses=2)

    status = client.get('trial/status')
    assert status.status_code == 200
    data = status.json()
    assert data['available'] is True and data['left'] == 2 and data['uses'] == 2
    token = data['token']
    assert len(token.split('.')) == 4 and token.split('.')[1] == '0'
    for secret in (CHAT_KEY_1, CHAT_KEY_2, IMAGE_KEY_1):
        assert secret not in status.text

    # Streaming completion decrements left and returns updated token without gzip buffering.
    with client.stream(
        'POST',
        'trial/complete',
        headers={'X-Trial-Token': token, 'Accept-Encoding': 'gzip'},
        json={'messages': [{'role': 'user', 'content': 'What is water?'}], 'system': 'You are ChemEZ.'},
    ) as resp:
        assert resp.status_code == 200
        assert 'content-encoding' not in resp.headers
        assert resp.headers.get('x-accel-buffering') == 'no'
        lines = [json.loads(line) for line in resp.iter_lines() if line.strip()]
    assert any('delta' in ev and 'polar covalent' in ev['delta'] for ev in lines)
    assert lines[-1]['done'] is True and lines[-1]['left'] == 1
    token = lines[-1]['token']
    assert token.split('.')[1] == '1'
    for secret in (CHAT_KEY_1, CHAT_KEY_2, IMAGE_KEY_1):
        assert secret not in json.dumps(lines)

    # Multimodal OpenAI image_url payload routes to the trial image slot and uses final daily question.
    FakeTrialProvider.asked = []
    with client.stream(
        'POST',
        'trial/complete',
        headers={'X-Trial-Token': token},
        json={
            'messages': [{
                'role': 'user',
                'content': [
                    {'type': 'text', 'text': 'Identify this dot.'},
                    {'type': 'image_url', 'image_url': {'url': f'data:image/png;base64,{ONE_PIXEL_PNG}'}},
                ],
            }],
            'system': None,
        },
    ) as resp:
        assert resp.status_code == 200
        lines = [json.loads(line) for line in resp.iter_lines() if line.strip()]
    assert FakeTrialProvider.asked == [
        ('https://integrate.api.nvidia.com/v1', 'meta/vision-one', IMAGE_KEY_1),
    ]
    assert lines[-1]['done'] is True and lines[-1]['left'] == 0
    token = lines[-1]['token']

    # Next request is refused with HTTP 402 and daily reset message.
    exhausted = client.post(
        'trial/complete',
        headers={'X-Trial-Token': token},
        json={'messages': [{'role': 'user', 'content': 'One more?'}]},
    )
    assert exhausted.status_code == 402
    body = exhausted.json()
    assert body['detail'] == USED_UP and body['left'] == 0 and body['token'] == token


def test_desktop_trial_complete_failure_does_not_decrement_left(trial_server):
    client, _trial, _app = trial_server(uses=2, broken=('nvidia/chat-one', 'deepseek-ai/chat-two'))
    token = client.get('trial/status').json()['token']
    with client.stream(
        'POST',
        'trial/complete',
        headers={'X-Trial-Token': token},
        json={'messages': [{'role': 'user', 'content': 'What is water?'}], 'system': 'You are ChemEZ.'},
    ) as resp:
        assert resp.status_code == 200
        lines = [json.loads(line) for line in resp.iter_lines() if line.strip()]
    assert len(lines) == 1 and 'error' in lines[0] and lines[0]['left'] == 2
    assert client.get('trial/status', headers={'X-Trial-Token': lines[0]['token']}).json()['left'] == 2


def test_desktop_trial_endpoints_when_trial_disabled(tmp_path):
    (tmp_path / 'web.html').write_text('<title>ChemEZ</title>')
    (tmp_path / 'assets').mkdir()
    app = create_web_app('http://127.0.0.1/chemez', tmp_path, SECRET, Sessions(), trial=None)
    server = serve(app)
    client = httpx.Client(base_url=server.address + '/chemez/api/', headers={'x-chemez': '1'}, timeout=30)
    try:
        assert client.get('trial/status').json() == {'available': False}
        assert client.post('trial/complete', json={'messages': [{'role': 'user', 'content': 'Hi'}]}).status_code == 404
    finally:
        client.close()
        server.finish()
