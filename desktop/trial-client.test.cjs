'use strict';
const { test } = require('node:test');
const assert = require('node:assert/strict');
const http = require('node:http');
const fs = require('node:fs');
const os = require('node:os');
const path = require('node:path');
const { createTrialClient, DAILY_USES, TRIAL_OVER_MESSAGE } = require('./trial-client.cjs');

function startFakeTrialServer(handler) {
  return new Promise((resolve, reject) => {
    const server = http.createServer(handler);
    server.on('error', reject);
    server.listen(0, '127.0.0.1', () => {
      resolve({
        url: `http://127.0.0.1:${server.address().port}/chemez/api/trial`,
        close: () => new Promise(done => server.close(done)),
      });
    });
  });
}

function readJsonBody(req) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    req.on('data', c => chunks.push(c));
    req.on('end', () => {
      try { resolve(JSON.parse(Buffer.concat(chunks).toString('utf8'))); }
      catch (err) { reject(err); }
    });
    req.on('error', reject);
  });
}

test('localState persists across instances and resets daily quota to 5 on a new UTC day', () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chemez-trial-day-'));
  let clock = Date.parse('2026-06-15T12:00:00Z');
  try {
    const client = createTrialClient({ userData: dir, now: () => clock });
    assert.equal(client.left(), DAILY_USES);
    assert.equal(client.started(), false);
    assert.equal(client.localState().day, '2026-06-15');

    // Simulate exhausted day persisted on disk.
    fs.writeFileSync(path.join(dir, 'trial-state.json'), JSON.stringify({
      day: '2026-06-15',
      used: 5,
      token: 'guest-token-abc',
      started: true,
    }));

    const sameDay = createTrialClient({ userData: dir, now: () => clock });
    assert.equal(sameDay.left(), 0);
    assert.equal(sameDay.started(), true);
    assert.equal(sameDay.localState().token, 'guest-token-abc');

    // Advance clock to next UTC day: quota resets immediately with zero network wait.
    clock = Date.parse('2026-06-16T00:00:01Z');
    assert.equal(sameDay.left(), 5);
    assert.equal(sameDay.localState().day, '2026-06-16');
    assert.equal(sameDay.localState().used, 0);
    assert.equal(sameDay.localState().token, 'guest-token-abc');
    assert.equal(sameDay.started(), true);
  } finally {
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('loopback shim authenticates bearer token, forwards multimodal payloads, streams SSE, and persists server quota', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chemez-trial-sse-'));
  const clock = Date.parse('2026-06-15T12:00:00Z');
  const received = [];
  const remote = await startFakeTrialServer(async (req, res) => {
    const body = await readJsonBody(req);
    received.push({
      url: req.url,
      csrf: req.headers['x-chemez'],
      token: req.headers['x-trial-token'] || '',
      body,
    });
    res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
    res.write(JSON.stringify({ delta: '{"blocks":[{"type":"markdown","text":"Ethanol ' }) + '\n');
    res.write(JSON.stringify({ delta: 'is polar."}]}' }) + '\n');
    res.write(JSON.stringify({ done: true, left: 4, day: '2026-06-15', token: 'tok.1.2026-06-15.sig' }) + '\n');
    res.end();
  });

  const client = createTrialClient({ userData: dir, baseUrl: remote.url, now: () => clock });
  try {
    const shim = await client.ensureServer();

    // Rejects missing or wrong bearer token.
    const unauth = await fetch(`${shim.endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: 'Bearer wrong' },
      body: JSON.stringify({ model: 'Free Trial', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(unauth.status, 401);

    // Multimodal OpenAI payload with system message + image_url data URL.
    const imageUrl = 'data:image/png;base64,iVBORw0KGgo=';
    const response = await fetch(`${shim.endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shim.token}` },
      body: JSON.stringify({
        model: 'Free Trial',
        stream: true,
        messages: [
          { role: 'system', content: 'You are ChemEZ.' },
          {
            role: 'user',
            content: [
              { type: 'text', text: 'Name this molecule.' },
              { type: 'image_url', image_url: { url: imageUrl } },
            ],
          },
        ],
      }),
    });
    assert.equal(response.status, 200);
    const sse = await response.text();
    assert.match(sse, /data: \{"choices":\[\{"delta":\{"content":/);
    assert.match(sse, /Ethanol /);
    assert.match(sse, /is polar\./);
    assert.match(sse, /data: \[DONE\]/);

    assert.equal(received.length, 1);
    assert.equal(received[0].url, '/chemez/api/trial/complete');
    assert.equal(received[0].csrf, '1');
    assert.equal(received[0].body.system, 'You are ChemEZ.');
    assert.equal(received[0].body.messages.length, 1);
    assert.equal(received[0].body.messages[0].content[1].image_url.url, imageUrl);

    // Persisted authoritative quota + token from server.
    assert.equal(client.left(), 4);
    assert.equal(client.localState().token, 'tok.1.2026-06-15.sig');
    const saved = JSON.parse(fs.readFileSync(path.join(dir, 'trial-state.json'), 'utf8'));
    assert.equal(saved.used, 1);
    assert.equal(saved.day, '2026-06-15');
    assert.equal(saved.token, 'tok.1.2026-06-15.sig');

    // Utility auto-title prompt does not hit remote server or spend a trial call.
    const utility = await fetch(`${shim.endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shim.token}` },
      body: JSON.stringify({
        model: 'Free Trial',
        messages: [
          { role: 'system', content: 'Reply exactly as instructed, with nothing else.' },
          { role: 'user', content: 'Name this chat' },
        ],
      }),
    });
    assert.equal(utility.status, 200);
    assert.equal((await utility.text()).trim(), 'data: [DONE]');
    assert.equal(received.length, 1);
    assert.equal(client.left(), 4);
  } finally {
    client.dispose();
    await remote.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

test('402 exhaustion updates left to 0, while streaming failure does not decrement quota', async () => {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'chemez-trial-err-'));
  const clock = Date.parse('2026-06-15T12:00:00Z');
  let mode = 'stream-error';
  const remote = await startFakeTrialServer(async (req, res) => {
    await readJsonBody(req);
    if (mode === 'stream-error') {
      res.writeHead(200, { 'Content-Type': 'application/x-ndjson' });
      res.write(JSON.stringify({ error: 'Provider busy', left: 5, day: '2026-06-15', token: 'tok.0.2026-06-15.sig' }) + '\n');
      res.end();
      return;
    }
    res.writeHead(402, { 'Content-Type': 'application/json' });
    res.end(JSON.stringify({ detail: TRIAL_OVER_MESSAGE, left: 0, day: '2026-06-15', token: 'tok.5.2026-06-15.sig' }));
  });

  const client = createTrialClient({ userData: dir, baseUrl: remote.url, now: () => clock });
  try {
    const shim = await client.ensureServer();

    // Streaming error emits SSE error and leaves quota at 5.
    const errRes = await fetch(`${shim.endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shim.token}` },
      body: JSON.stringify({ model: 'Free Trial', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(errRes.status, 200);
    const errText = await errRes.text();
    assert.match(errText, /Provider busy/);
    assert.equal(client.left(), 5);

    // HTTP 402 updates local left to 0 and returns 402 JSON error.
    mode = 'exhausted';
    const exhaustedRes = await fetch(`${shim.endpoint}/chat/completions`, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', Authorization: `Bearer ${shim.token}` },
      body: JSON.stringify({ model: 'Free Trial', messages: [{ role: 'user', content: 'hi' }] }),
    });
    assert.equal(exhaustedRes.status, 402);
    const exhaustedJson = await exhaustedRes.json();
    assert.match(exhaustedJson.error.message, /today’s free questions/);
    assert.equal(client.left(), 0);

    // dispose() stops the loopback server cleanly.
    client.dispose();
    await assert.rejects(() => client.ensureServer(), /disposed/);
  } finally {
    client.dispose();
    await remote.close();
    fs.rmSync(dir, { recursive: true, force: true });
  }
});
