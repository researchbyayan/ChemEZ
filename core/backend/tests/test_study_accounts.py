"""Study data through the real app: one account never sees another's, and old databases open safely."""
import asyncio
import json
import sqlite3

import pytest
from httpx import ASGITransport, AsyncClient

from chemez import cloud_history
from chemez.app import create_app
from chemez.storage import Store

from test_app import MemoryVault, configure

A, B = '11111111-2222-3333-4444-555555555555', 'publik-' + 'b' * 32
CARD = {'topic': 'Acids', 'front': 'What is an acid?', 'back': 'A proton donor'}


class StudyProvider:
    reply, started, release = '', None, None

    def __init__(self, *args):
        pass

    async def stream(self, messages, system=None):
        if self.started:
            self.started.set()
            await self.release.wait()
        yield self.reply


@pytest.fixture
async def client(tmp_path, monkeypatch):
    async def idle(self):
        await asyncio.Event().wait()
    monkeypatch.setattr(cloud_history.CloudHistory, 'sync', idle)  # nothing is uploaded
    StudyProvider.reply, StudyProvider.started = json.dumps({'cards': [CARD]}), None
    app = create_app(tmp_path, 'test-token', MemoryVault(), StudyProvider)
    async with AsyncClient(transport=ASGITransport(app=app), base_url='http://test', headers={'Authorization': 'Bearer test-token'}) as client:
        client.app_instance = app
        yield client


async def sign_in(client, subject=None):
    payload = {'subject': subject, 'token': 'token'} if subject else {}
    assert (await client.post('/history/session', json=payload)).status_code == 200


async def fronts(client):
    return [card['front'] for card in (await client.get('/study/flashcards')).json()['cards']]


async def test_every_study_route_needs_the_token(client):
    for method, route in [('GET', '/study/flashcards'), ('GET', '/study/quizzes'), ('GET', '/tutor/sessions'), ('GET', '/mastery'), ('GET', '/study/export'), ('DELETE', '/study/data')]:
        assert (await client.request(method, route, headers={'Authorization': 'Bearer wrong'})).status_code == 401


async def test_accounts_are_separate_and_live_in_their_own_folder(client, tmp_path):
    await sign_in(client, A)
    card = (await client.post('/study/flashcards', json=CARD)).json()['card']
    await sign_in(client, B)
    assert await fronts(client) == []
    assert (await client.delete('/study/flashcards/' + card['id'])).status_code == 404
    await sign_in(client)
    assert await fronts(client) == []
    await sign_in(client, A)
    assert await fronts(client) == [CARD['front']]
    # Deleting the account removes this folder, and every study row with it.
    rows = sqlite3.connect(tmp_path / 'accounts' / A / 'chemez.sqlite3').execute('SELECT COUNT(*) FROM flashcards').fetchone()
    shared = sqlite3.connect(tmp_path / 'chemez.sqlite3').execute('SELECT COUNT(*) FROM flashcards').fetchone()
    assert (rows, shared) == ((1,), (0,))


@pytest.mark.parametrize('next_account,status,saved', [(B, 409, []), (None, 409, []), (A, 200, [CARD['front']])])
async def test_switching_account_during_generation(client, next_account, status, saved):
    """A refreshed sign-in of the same person keeps the cards; anyone else never receives them."""
    await configure(client)
    await sign_in(client, A)
    StudyProvider.started, StudyProvider.release = asyncio.Event(), asyncio.Event()
    request = asyncio.create_task(client.post('/study/flashcards/generate', json={'topic': 'Acids', 'count': 1}))
    await StudyProvider.started.wait()
    await sign_in(client, next_account)
    StudyProvider.release.set()
    assert (await request).status_code == status
    assert await fronts(client) == saved
    await sign_in(client, A)
    assert await fronts(client) == saved


async def test_wrong_chemistry_is_caught_by_the_worker_process(client):
    await configure(client)
    StudyProvider.reply = json.dumps({'cards': [CARD, {'front': 'What is the SMILES string for acetone?', 'back': 'CCO'}]})
    body = (await client.post('/study/flashcards/generate', json={'topic': 'Acids', 'count': 2})).json()
    assert [card['front'] for card in body['cards']] == [CARD['front']]


async def test_no_key_gives_the_usual_message(client):
    response = await client.post('/study/quizzes/generate', json={'topic': 'Acids'})
    assert (response.status_code, response.json()['detail']) == (400, 'Choose an API provider and model in Settings first.')


async def test_export_and_clear(client):
    await client.post('/study/flashcards', json=CARD)
    exported = (await client.get('/study/export')).json()
    assert set(exported) == {'tutor_sessions', 'study', 'mastery'} and len(exported['study']['flashcards']) == 1
    chat = client.app_instance.state.store.create('Kept')
    assert (await client.delete('/study/data')).json() == {'ok': True}
    assert await fronts(client) == [] and client.app_instance.state.store.exists(chat)


def test_an_old_database_gains_study_tables_and_keeps_its_chats(tmp_path):
    old = sqlite3.connect(tmp_path / 'chemez.sqlite3')
    old.executescript('''
      CREATE TABLE settings (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
      CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, updated TEXT NOT NULL);
      CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL, created TEXT NOT NULL);
      INSERT INTO conversations VALUES ('c','Old chat','2025-01-01');
      INSERT INTO messages VALUES ('m','c','user','{"text":"What is aspirin?"}','2025-01-01');
    ''')
    old.close()
    for _ in range(2):  # opening again changes nothing
        store = Store(tmp_path)
        assert store.messages('c')[0]['content'] == {'text': 'What is aspirin?'}
        assert store.search('aspirin')[0]['id'] == 'c'
        tables = {row[0] for row in store.db.execute("SELECT name FROM sqlite_master WHERE type='table'")}
        assert {'flashcards', 'quizzes', 'quiz_results', 'tutor_sessions'} <= tables
        store.db.close()


async def test_study_text_is_never_logged(client, caplog):
    await configure(client)
    StudyProvider.reply = 'PRIVATE not json'
    caplog.set_level('DEBUG', logger='chemez')
    response = await client.post('/study/flashcards/generate', json={'topic': 'PRIVATE topic'})
    assert response.status_code == 502 and 'PRIVATE' not in response.text and 'PRIVATE' not in caplog.text
