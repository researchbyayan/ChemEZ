"""Upgrading from 0.1.4, which had no accounts: its chats must appear after signing in, once and for one person."""
import asyncio
import json
import sqlite3

import httpx

from chemez.cloud_history import CloudHistory
from chemez.storage import Store

FIRST = '11111111-2222-3333-4444-555555555555'
SECOND = '99999999-2222-3333-4444-555555555555'
# The tables exactly as ChemEZ 0.1.4 made them, with its later columns added at the end.
SCHEMA_0_1_4 = '''
CREATE TABLE settings (id INTEGER PRIMARY KEY, value TEXT NOT NULL);
CREATE TABLE conversations (id TEXT PRIMARY KEY, title TEXT NOT NULL, updated TEXT NOT NULL,
  pinned INTEGER NOT NULL DEFAULT 0, archived INTEGER NOT NULL DEFAULT 0, named INTEGER NOT NULL DEFAULT 0);
CREATE TABLE messages (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, role TEXT NOT NULL, content TEXT NOT NULL,
  created TEXT NOT NULL, response_style TEXT, follow_ups TEXT);
CREATE TABLE message_search (id TEXT PRIMARY KEY, conversation_id TEXT NOT NULL, text TEXT NOT NULL);
'''


def old_computer(folder):
    db = sqlite3.connect(folder / 'chemez.sqlite3')
    db.executescript(SCHEMA_0_1_4)
    db.execute('INSERT INTO settings VALUES (1,?)', (json.dumps({'provider': 'gemini', 'model': 'm', 'endpoint': ''}),))
    for n in range(3):
        db.execute('INSERT INTO conversations VALUES (?,?,?,?,?,1)', (f'chat-{n}', f'Old chat {n}', f'2026-11-0{n + 1}', n == 0, n == 2))
        for m, role in enumerate(('user', 'assistant')):
            db.execute('INSERT INTO messages VALUES (?,?,?,?,?,NULL,NULL)',
                       (f'm-{n}-{m}', f'chat-{n}', role, json.dumps([{'type': 'markdown', 'text': f'ethanol {n}'}]), '2026-11-01'))
    db.commit()
    db.close()
    return Store(folder)


def with_accounts(folder, scenario):
    async def main():
        opened = []

        async def sign_in(subject):
            history = CloudHistory(folder, subject, 'token')
            history.worker.cancel()
            await history.client.aclose()
            history.client = httpx.AsyncClient(transport=httpx.MockTransport(lambda request: httpx.Response(204)))
            opened.append(history)
            return history
        try:
            await scenario(sign_in)
        finally:
            for history in opened:
                await history.client.aclose()
    asyncio.run(main())


def titles(history):
    return {row[0] for row in history.db.execute('SELECT title FROM conversations')}


def test_earlier_chats_move_to_the_first_account_whole_and_are_queued_for_backup(tmp_path):
    earlier = old_computer(tmp_path)

    async def scenario(sign_in):
        first = await sign_in(FIRST)
        assert first.adopt_earlier(earlier) == 3
        assert titles(first) == {'Old chat 0', 'Old chat 1', 'Old chat 2'}
        assert first.db.execute('SELECT pinned,archived,named FROM conversations ORDER BY id').fetchall() == [(1, 0, 1), (0, 0, 1), (0, 1, 1)]
        assert first.db.execute('SELECT id FROM messages ORDER BY rowid').fetchall() == [(f'm-{n}-{m}',) for n in range(3) for m in range(2)]
        assert first.db.execute("SELECT COUNT(*) FROM message_search WHERE text LIKE '%ethanol%'").fetchone()[0] == 6
        assert first.db.execute("SELECT COUNT(*) FROM sync_queue WHERE op='put'").fetchone()[0] == 3
        assert earlier.config()['provider'] == 'gemini'  # settings stay
        assert earlier.db.execute('SELECT COUNT(*) FROM messages').fetchone()[0] == 0
        # Deleting one later does not bring it back.
        first.db.execute("DELETE FROM conversations WHERE id='chat-1'")
        first.db.commit()
        assert first.adopt_earlier(earlier) == 0 and len(titles(first)) == 2
    with_accounts(tmp_path, scenario)


def test_the_next_person_never_gets_them_even_if_the_move_stopped_half_way(tmp_path):
    earlier = old_computer(tmp_path)

    async def scenario(sign_in):
        first = await sign_in(FIRST)
        earlier.db.execute('CREATE TRIGGER stop BEFORE DELETE ON conversations BEGIN SELECT RAISE(ABORT,\'power cut\'); END')
        try:
            first.adopt_earlier(earlier)
        except sqlite3.DatabaseError:
            pass
        assert earlier.db.execute('SELECT COUNT(*) FROM messages').fetchone()[0] == 6  # nothing lost
        second = await sign_in(SECOND)
        assert second.adopt_earlier(earlier) == 0 and titles(second) == set()
        earlier.db.execute('DROP TRIGGER stop')
        assert first.adopt_earlier(earlier) == 3 and len(titles(first)) == 3  # finished, without copies
        assert first.db.execute('SELECT COUNT(*) FROM messages').fetchone()[0] == 6
    with_accounts(tmp_path, scenario)


def test_a_new_computer_has_nothing_to_move(tmp_path):
    async def scenario(sign_in):
        assert (await sign_in(FIRST)).adopt_earlier(Store(tmp_path)) == 0
        assert (await sign_in(SECOND)).adopt_earlier(Store(tmp_path)) == 0
    with_accounts(tmp_path, scenario)
