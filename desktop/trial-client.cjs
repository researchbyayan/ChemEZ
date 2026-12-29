'use strict';
// Desktop daily free-trial client: tracks 5 free questions per UTC calendar day locally and
// exposes a lazy loopback OpenAI-compatible shim that forwards completions to Render's hosted
// trial proxy without shipping any API keys in the desktop app.
const http = require('node:http');
const fs = require('node:fs');
const path = require('node:path');
const crypto = require('node:crypto');

const DEFAULT_TRIAL_URL = 'https://labezhq.onrender.com/chemez/api/trial';
const DAILY_USES = 5;
const MAX_BODY_BYTES = 24 * 1024 * 1024;
const TRIAL_OVER_MESSAGE = 'You have used today’s free questions. Sign in and connect your own AI service, or come back tomorrow.';
const ISO_DAY = /^\d{4}-\d{2}-\d{2}$/;

function utcToday(now = Date.now) {
  return new Date(now()).toISOString().slice(0, 10);
}

function clampUsed(value, uses = DAILY_USES) {
  if (!Number.isFinite(value)) return 0;
  return Math.max(0, Math.min(uses, Math.floor(value)));
}

function safeEqual(a, b) {
  if (typeof a !== 'string' || typeof b !== 'string') return false;
  const ba = Buffer.from(a);
  const bb = Buffer.from(b);
  return ba.length === bb.length && crypto.timingSafeEqual(ba, bb);
}

function extractMessagesAndSystem(openaiMessages) {
  const systemParts = [];
  const messages = [];
  for (const item of openaiMessages) {
    if (!item || typeof item !== 'object') continue;
    const role = item.role;
    const content = item.content;
    if (role === 'system') {
      if (typeof content === 'string' && content) {
        systemParts.push(content);
      } else if (Array.isArray(content)) {
        const joined = content
          .filter(part => part && part.type === 'text' && typeof part.text === 'string')
          .map(part => part.text)
          .join('\n')
          .trim();
        if (joined) systemParts.push(joined);
      }
      continue;
    }
    if (role === 'user' || role === 'assistant') {
      messages.push({ role, content });
    }
  }
  return {
    messages,
    system: systemParts.length ? systemParts.join('\n\n') : null,
  };
}

function writeJson(res, status, payload) {
  if (res.headersSent) return;
  const body = JSON.stringify(payload);
  res.writeHead(status, {
    'Content-Type': 'application/json; charset=utf-8',
    'Cache-Control': 'no-store',
  });
  res.end(body);
}

function readRequestBody(req, limitBytes) {
  return new Promise((resolve, reject) => {
    const chunks = [];
    let total = 0;
    let settled = false;
    req.on('data', chunk => {
      if (settled) return;
      total += chunk.length;
      if (total > limitBytes) {
        settled = true;
        reject(Object.assign(new Error('Request body too large.'), { status: 413 }));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => {
      if (settled) return;
      settled = true;
      resolve(Buffer.concat(chunks).toString('utf8'));
    });
    req.on('error', err => {
      if (settled) return;
      settled = true;
      reject(err);
    });
  });
}

function createTrialClient(options = {}) {
  const userData = options.userData;
  const baseUrl = String(options.baseUrl || DEFAULT_TRIAL_URL).replace(/\/+$/, '');
  const fetchImpl = options.fetchImpl || globalThis.fetch;
  const now = options.now || (() => Date.now());
  const uses = Number.isInteger(options.uses) && options.uses > 0 ? options.uses : DAILY_USES;
  const stateFile = path.join(userData, 'trial-state.json');

  let cached = null;
  let serverPromise = null;
  let server = null;
  let shimToken = '';
  let disposed = false;

  function readDiskState() {
    try {
      const raw = JSON.parse(fs.readFileSync(stateFile, 'utf8'));
      if (!raw || typeof raw !== 'object') return null;
      return {
        day: typeof raw.day === 'string' && ISO_DAY.test(raw.day) ? raw.day : '',
        used: clampUsed(Number(raw.used), uses),
        token: typeof raw.token === 'string' ? raw.token : '',
        started: Boolean(raw.started),
      };
    } catch {
      return null;
    }
  }

  function persistState(state) {
    cached = { ...state };
    try {
      fs.mkdirSync(path.dirname(stateFile), { recursive: true });
      const tmp = `${stateFile}.${process.pid}.${crypto.randomBytes(4).toString('hex')}.tmp`;
      fs.writeFileSync(tmp, JSON.stringify({
        day: state.day,
        used: state.used,
        token: state.token,
        started: state.started,
      }), { mode: 0o600 });
      fs.renameSync(tmp, stateFile);
    } catch {
      // Keep in-memory state if userData is temporarily unwritable.
    }
  }

  function localState() {
    const today = utcToday(now);
    const base = cached || readDiskState() || { day: today, used: 0, token: '', started: false };
    if (base.day !== today) {
      return {
        day: today,
        used: 0,
        token: base.token || '',
        started: Boolean(base.started),
      };
    }
    return {
      day: today,
      used: clampUsed(base.used, uses),
      token: base.token || '',
      started: Boolean(base.started),
    };
  }

  function left() {
    return Math.max(0, uses - localState().used);
  }

  function started() {
    return localState().started;
  }

  function markStarted() {
    const state = localState();
    if (!state.started) {
      persistState({ ...state, started: true });
    }
  }

  function applyServerUpdate(payload) {
    if (!payload || typeof payload !== 'object') return;
    const current = localState();
    const today = utcToday(now);
    const nextDay = typeof payload.day === 'string' && ISO_DAY.test(payload.day) ? payload.day : today;
    let nextUsed = current.used;
    if (typeof payload.left === 'number' && Number.isFinite(payload.left)) {
      nextUsed = nextDay === today ? clampUsed(uses - Math.floor(payload.left), uses) : 0;
    }
    const nextToken = typeof payload.token === 'string' && payload.token ? payload.token : current.token;
    persistState({
      day: nextDay,
      used: nextUsed,
      token: nextToken,
      started: current.started,
    });
  }

  async function handleCompletion(req, res) {
    const auth = req.headers.authorization || '';
    if (!safeEqual(auth, `Bearer ${shimToken}`)) {
      writeJson(res, 401, { error: { message: 'Unauthorized.' } });
      return;
    }
    if (req.method !== 'POST' || (req.url !== '/v1/chat/completions' && req.url !== '/chat/completions')) {
      writeJson(res, 404, { error: { message: 'Not found.' } });
      return;
    }
    let body;
    try {
      const text = await readRequestBody(req, MAX_BODY_BYTES);
      body = JSON.parse(text);
    } catch (error) {
      writeJson(res, error?.status || 400, { error: { message: 'Invalid completion request.' } });
      return;
    }
    if (!body || !Array.isArray(body.messages) || body.messages.length === 0) {
      writeJson(res, 400, { error: { message: 'Messages are required.' } });
      return;
    }

    const { messages, system } = extractMessagesAndSystem(body.messages);
    if (!messages.length) {
      writeJson(res, 400, { error: { message: 'At least one conversation message is required.' } });
      return;
    }

    // Utility prompts (auto-title, drawing selector) do not spend daily trial calls.
    if (typeof system === 'string' && system.startsWith('Reply exactly as instructed')) {
      res.writeHead(200, {
        'Content-Type': 'text/event-stream; charset=utf-8',
        'Cache-Control': 'no-cache',
        'Connection': 'keep-alive',
      });
      res.end('data: [DONE]\n\n');
      return;
    }

    const controller = new AbortController();
    res.on('close', () => {
      if (!res.writableEnded) controller.abort();
    });

    const current = localState();
    const headers = {
      'Content-Type': 'application/json',
      'X-ChemEZ': '1',
      ...(current.token ? { 'X-Trial-Token': current.token } : {}),
    };

    let upstream;
    try {
      upstream = await fetchImpl(`${baseUrl}/complete`, {
        method: 'POST',
        headers,
        body: JSON.stringify({ messages, system }),
        signal: controller.signal,
      });
    } catch (error) {
      if (controller.signal.aborted) {
        if (!res.writableEnded) res.end();
        return;
      }
      writeJson(res, 502, { error: { message: 'Could not reach the ChemEZ free trial service. Check your internet connection and try again.' } });
      return;
    }

    if (!upstream.ok) {
      const data = await upstream.json().catch(() => ({}));
      applyServerUpdate(data);
      const status = upstream.status === 402 ? 402 : 502;
      const detail = typeof data?.detail === 'string' && data.detail
        ? data.detail
        : status === 402
          ? TRIAL_OVER_MESSAGE
          : 'The free trial service is temporarily unavailable. Try again in a moment.';
      writeJson(res, status, { error: { message: detail } });
      return;
    }

    res.writeHead(200, {
      'Content-Type': 'text/event-stream; charset=utf-8',
      'Cache-Control': 'no-cache',
      'Connection': 'keep-alive',
    });

    const decoder = new TextDecoder();
    let buffer = '';
    let sentDone = false;

    const processLine = line => {
      const trimmed = line.trim();
      if (!trimmed) return;
      let event;
      try {
        event = JSON.parse(trimmed);
      } catch {
        return;
      }
      if (typeof event.delta === 'string' && event.delta) {
        const chunk = { choices: [{ delta: { content: event.delta } }] };
        res.write(`data: ${JSON.stringify(chunk)}\n\n`);
      }
      if (event.done) {
        applyServerUpdate(event);
        if (!sentDone) {
          sentDone = true;
          res.write('data: [DONE]\n\n');
        }
      } else if (event.error) {
        applyServerUpdate(event);
        res.write(`data: ${JSON.stringify({ error: { message: String(event.error) } })}\n\n`);
      }
    };

    try {
      if (upstream.body) {
        for await (const rawChunk of upstream.body) {
          if (controller.signal.aborted || res.writableEnded) break;
          buffer += typeof rawChunk === 'string' ? rawChunk : decoder.decode(rawChunk, { stream: true });
          let newline;
          while ((newline = buffer.indexOf('\n')) !== -1) {
            const line = buffer.slice(0, newline);
            buffer = buffer.slice(newline + 1);
            processLine(line);
          }
        }
        buffer += decoder.decode();
        if (buffer.trim()) processLine(buffer);
      }
    } catch (error) {
      if (!controller.signal.aborted && !res.writableEnded) {
        res.write(`data: ${JSON.stringify({ error: { message: 'The free trial connection ended before the answer finished. Try again.' } })}\n\n`);
      }
    } finally {
      if (!res.writableEnded) {
        if (!sentDone) res.write('data: [DONE]\n\n');
        res.end();
      }
    }
  }

  function ensureServer() {
    if (disposed) return Promise.reject(new Error('Trial client has been disposed.'));
    if (serverPromise) return serverPromise;
    shimToken = crypto.randomBytes(24).toString('hex');
    serverPromise = new Promise((resolve, reject) => {
      const instance = http.createServer((req, res) => {
        void handleCompletion(req, res).catch(() => {
          if (!res.headersSent) writeJson(res, 502, { error: { message: 'Trial proxy failed.' } });
          else if (!res.writableEnded) res.end();
        });
      });
      instance.on('error', err => {
        serverPromise = null;
        reject(err);
      });
      instance.listen(0, '127.0.0.1', () => {
        server = instance;
        instance.unref?.();
        const address = instance.address();
        resolve({
          endpoint: `http://127.0.0.1:${address.port}/v1`,
          token: shimToken,
        });
      });
    });
    return serverPromise;
  }

  function dispose() {
    disposed = true;
    serverPromise = null;
    if (server) {
      try { server.close(); } catch {}
      server = null;
    }
  }

  return {
    uses,
    localState,
    left,
    started,
    markStarted,
    ensureServer,
    dispose,
  };
}

module.exports = {
  DEFAULT_TRIAL_URL,
  DAILY_USES,
  TRIAL_OVER_MESSAGE,
  createTrialClient,
};
