import asyncio
import gzip
import json
from uuid import UUID

import httpx
from fastapi import HTTPException
from .storage import Store

ENDPOINT = 'https://br-small-mode-bejjy4h3-chathistory.compute.c-9.us-east-2.aws.neon.tech/'
FIELDS = 'id,title,updated,pinned,archived,named'


class CloudHistory:
    """Account-local working copy with a persistent queue for cloud writes."""
    def __init__(self, directory, subject, token):
        folder = directory / 'accounts' / str(UUID(subject))
        folder.mkdir(parents=True, exist_ok=True)
        self.store = Store(folder)
        self.client = httpx.AsyncClient(headers={'Authorization': 'Bearer '+token}, timeout=45)
        self.db = self.store.db
        self.db.executescript("""
          CREATE TABLE IF NOT EXISTS sync_queue(id TEXT PRIMARY KEY, op TEXT, revision INTEGER);
          CREATE TRIGGER IF NOT EXISTS queue_chat_update AFTER UPDATE ON conversations BEGIN
            INSERT INTO sync_queue VALUES(NEW.id,'put',1) ON CONFLICT(id) DO UPDATE SET op='put',revision=revision+1;
          END;
          CREATE TRIGGER IF NOT EXISTS queue_chat_delete AFTER DELETE ON conversations BEGIN
            INSERT INTO sync_queue VALUES(OLD.id,'delete',1) ON CONFLICT(id) DO UPDATE SET op='delete',revision=revision+1;
          END;
        """)
        self.worker = asyncio.create_task(self.sync())

    async def close(self):
        self.worker.cancel()
        await asyncio.gather(self.worker, return_exceptions=True)
        await self.client.aclose()
        self.db.close()

    async def sync(self):
        while True:
            for cid, op, revision in self.db.execute('SELECT * FROM sync_queue').fetchall():
                try:
                    params = {'id':cid}
                    if op == 'delete':
                        response = await self.client.delete(ENDPOINT, params=params)
                    else:
                        row = self.db.execute('SELECT '+FIELDS+' FROM conversations WHERE id=?',(cid,)).fetchone()
                        chat = dict(zip(FIELDS.split(','), row))
                        response = await self.client.put(ENDPOINT, params=params,json={'conversation':chat,'messages':self.store.messages(cid)})
                    response.raise_for_status()
                    with self.db:
                        self.db.execute('DELETE FROM sync_queue WHERE id=? AND revision=?',(cid,revision))
                except httpx.HTTPError:
                    break
            await asyncio.sleep(3)

    async def listing(self):
        try:
            response = await self.client.get(ENDPOINT)
            response.raise_for_status()
            items = {item['id']:item for item in response.json()}
        except httpx.HTTPError:
            return self.store.conversations()
        local = {item['id']:item for item in self.store.conversations()}
        for cid, op in self.db.execute('SELECT id,op FROM sync_queue'):
            if op=='delete':
                items.pop(cid,None)
            elif cid in local:
                items[cid]=local[cid]
        return sorted(items.values(), key=lambda item:item['updated'],reverse=True)

    async def hydrate(self,cid):
        if self.db.execute('SELECT 1 FROM sync_queue WHERE id=?',(cid,)).fetchone():
            return
        try:
            response=await self.client.get(ENDPOINT,params={'id':cid})
            if response.status_code==404:
                raise HTTPException(404,'Conversation not found.')
            response.raise_for_status()
        except httpx.HTTPError:
            if self.store.exists(cid):
                return
            raise HTTPException(503,'Sign in again or reconnect to restore this conversation.')
        archive=json.loads(gzip.decompress(response.content))
        chat=archive['conversation']
        if chat['id']!=cid:
            raise HTTPException(502,'Backup identity mismatch.')
        if self.db.execute('SELECT 1 FROM sync_queue WHERE id=?',(cid,)).fetchone():
            return
        with self.db:
            self.db.execute('DELETE FROM message_search WHERE conversation_id=?',(cid,))
            self.db.execute('DELETE FROM messages WHERE conversation_id=?',(cid,))
            self.db.execute('INSERT OR REPLACE INTO conversations ('+FIELDS+') VALUES (?,?,?,?,?,?)',tuple(chat[k] for k in FIELDS.split(',')))
            for m in archive['messages']:
                self.db.execute('INSERT INTO messages VALUES (?,?,?,?,?,?,?)',(m['id'],cid,m['role'],json.dumps(m['content']),chat['updated'],m.get('response_style'),json.dumps(m['follow_ups']) if m.get('follow_ups') else None))
                self.db.execute('INSERT INTO message_search VALUES (?,?,?)',(m['id'],cid,self.store.searchable(m['content'])))
