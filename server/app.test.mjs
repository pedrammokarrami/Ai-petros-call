// End-to-end tests for the Petros Call server (node --test).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { createApp, createConfig } from './app.mjs';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `petros-call-${prefix}-`));
}

async function startServer(env = {}, { seed } = {}) {
  const dataDir = tempDir('data');
  const config = createConfig({ DATA_DIR: dataDir, TZ_NAME: 'UTC', ...env });
  const app = createApp({
    config,
    seed: seed ?? { threads: [], contacts: [{ id: 'c1', name: 'Elena Rostova', phone: '+1 (415) 555-0142' }] },
    contacts: seed?.contacts ?? [{ id: 'c1', name: 'Elena Rostova', phone: '+1 (415) 555-0142' }],
    logger: { log() {}, warn() {}, error() {} },
  });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  const { port } = app.address();
  const base = `http://127.0.0.1:${port}`;
  return {
    base,
    dataDir,
    app,
    async stop() {
      app.broadcastState = () => {};
      await new Promise((resolve) => app.close(resolve));
    },
  };
}

async function json(res) {
  const body = await res.json();
  return { status: res.status, body };
}

test('health and state start empty and report demo mode', async () => {
  const s = await startServer();
  try {
    const health = await json(await fetch(`${s.base}/api/health`));
    assert.equal(health.status, 200);
    assert.equal(health.body.service, 'petros-call');
    assert.equal(health.body.gateway.configured, false);

    const state = await json(await fetch(`${s.base}/api/state`));
    assert.equal(state.body.demo, true);
    assert.deepEqual(state.body.threads, []);
  } finally {
    await s.stop();
  }
});

test('inbound sms:received webhook creates the thread and unread message', async () => {
  const s = await startServer();
  try {
    const payload = {
      id: 'evt_1',
      event: 'sms:received',
      deviceId: 'dev_1',
      payload: {
        messageId: 'gw-42',
        sender: '+1 (415) 555-0142',
        recipient: '+1 (415) 555-0100',
        simNumber: 1,
        message: 'Hello from the Android gateway',
        receivedAt: new Date().toISOString(),
      },
    };
    const res = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(payload),
    });
    const body = await res.json();
    assert.equal(res.status, 200);
    assert.equal(body.ok, true);

    const state = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(state.threads.length, 1);
    const thread = state.threads[0];
    assert.equal(thread.name, 'Elena Rostova', 'contact name is resolved by phone number');
    assert.equal(thread.unreadCount, 1);
    assert.equal(thread.messages.length, 1);
    assert.equal(thread.messages[0].sender, 'them');
    assert.equal(thread.messages[0].text, 'Hello from the Android gateway');

    // A second message from the same number reuses the thread.
    const second = { ...payload, payload: { ...payload.payload, messageId: 'gw-43', message: 'Second' } };
    await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(second),
    });
    const after = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(after.threads.length, 1);
    assert.equal(after.threads[0].messages.length, 2);
    assert.equal(after.threads[0].unreadCount, 2);

    // Non SMS events are ignored.
    const ignored = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'sms:delivered', payload: { messageId: 'x' } }),
    });
    assert.equal(ignored.status, 400);
  } finally {
    await s.stop();
  }
});

test('inbox accepts the flat SmsForwarder-style body', async () => {
  const s = await startServer();
  try {
    const res = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ from: '+989121234567', text: 'سلام از اندروید' }),
    });
    assert.equal(res.status, 200);
    const state = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(state.threads[0].name, '+989121234567');
    assert.equal(state.threads[0].messages[0].text, 'سلام از اندروید');
  } finally {
    await s.stop();
  }
});

test('webhook secret is enforced with the header or an HMAC signature', async () => {
  const s = await startServer({ WEBHOOK_SECRET: 's3cret' });
  try {
    const body = JSON.stringify({ event: 'sms:received', payload: { sender: '+15550001', message: 'hi' } });
    const denied = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(denied.status, 401);

    const viaHeader = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-petros-secret': 's3cret' },
      body,
    });
    assert.equal(viaHeader.status, 200);

    const signature = crypto.createHmac('sha256', 's3cret').update(body).digest('hex');
    const viaSignature = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-signature': `sha256=${signature}` },
      body,
    });
    assert.equal(viaSignature.status, 200);
  } finally {
    await s.stop();
  }
});

test('sending a message stores it and produces the demo reply', async () => {
  const s = await startServer();
  try {
    const opened = await (
      await fetch(`${s.base}/api/threads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Elena Rostova', phone: '+1 (415) 555-0142' }),
      })
    ).json();
    const threadId = opened.threadId;
    assert.ok(threadId);

    const sent = await (
      await fetch(`${s.base}/api/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ threadId, text: 'On my way' }),
      })
    ).json();
    const mine = sent.threads[0].messages.find((m) => m.text === 'On my way');
    assert.equal(mine.sender, 'me');
    assert.equal(mine.status, 'Server-Routed');

    // Demo mode answers after ~1.8s.
    await new Promise((resolve) => setTimeout(resolve, 2100));
    const state = await (await fetch(`${s.base}/api/state`)).json();
    const thread = state.threads.find((t) => t.id === threadId);
    assert.equal(thread.messages.length, 2);
    assert.equal(thread.messages[1].sender, 'them');
    assert.match(thread.messages[1].text, /Got it/);
  } finally {
    await s.stop();
  }
});

test('send forwards the SMS to the Android gateway API and records the status', async () => {
  const captured = [];
  const gatewayServer = http.createServer((req, res) => {
    let raw = '';
    req.on('data', (c) => (raw += c));
    req.on('end', () => {
      captured.push({ url: req.url, auth: req.headers.authorization, body: JSON.parse(raw) });
      res.writeHead(202, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ id: 'gw-msg-1', state: 'Pending' }));
    });
  });
  await new Promise((resolve) => gatewayServer.listen(0, '127.0.0.1', resolve));
  const gatewayPort = gatewayServer.address().port;

  const s = await startServer({
    SMS_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
    SMS_GATEWAY_USER: 'petros',
    SMS_GATEWAY_PASS: 'pw',
    SMS_GATEWAY_SIM: '1',
  });
  try {
    const opened = await (
      await fetch(`${s.base}/api/threads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Elena Rostova', phone: '+1 (415) 555-0142' }),
      })
    ).json();

    const state = await (
      await fetch(`${s.base}/api/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ threadId: opened.threadId, text: 'Real SMS' }),
      })
    ).json();

    assert.equal(state.demo, false);
    assert.equal(captured.length, 1);
    assert.equal(captured[0].url, '/3rdparty/v1/message');
    assert.equal(captured[0].auth, 'Basic ' + Buffer.from('petros:pw').toString('base64'));
    assert.deepEqual(captured[0].body.phoneNumbers, ['+1 (415) 555-0142']);
    assert.equal(captured[0].body.text, 'Real SMS');
    assert.equal(captured[0].body.simNumber, 1);

    const thread = state.threads.find((t) => t.id === opened.threadId);
    assert.equal(thread.messages[0].status, 'Server-Routed');

    // In gateway mode there is no scripted demo reply.
    await new Promise((resolve) => setTimeout(resolve, 2000));
    const later = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(later.threads.find((t) => t.id === opened.threadId).messages.length, 1);
  } finally {
    await s.stop();
    await new Promise((resolve) => gatewayServer.close(resolve));
  }
});

test('thread mutations: pin, read, delete and device registration', async () => {
  const s = await startServer(
    {},
    {
      seed: {
        threads: [
          {
            id: 'th-1',
            name: 'Elena Rostova',
            phone: '+1 (415) 555-0142',
            pinned: false,
            unreadCount: 3,
            lastTimestamp: '3:16 PM',
            routeMode: 'server-routed',
            messages: [{ id: 'm-1', sender: 'them', text: 'Ping', timestamp: '3:16 PM' }],
          },
        ],
        contacts: [],
      },
    },
  );
  try {
    const pinned = await (
      await fetch(`${s.base}/api/threads/th-1/pin`, { method: 'POST' })
    ).json();
    assert.equal(pinned.threads[0].pinned, true);

    const read = await (
      await fetch(`${s.base}/api/threads/th-1/read`, { method: 'POST' })
    ).json();
    assert.equal(read.threads[0].unreadCount, 0);

    const device = await (
      await fetch(`${s.base}/api/devices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'apns-token-1', platform: 'ios' }),
      })
    ).json();
    assert.equal(device.devices, 1);

    const removed = await (await fetch(`${s.base}/api/threads/th-1`, { method: 'DELETE' })).json();
    assert.equal(removed.threads.length, 0);
  } finally {
    await s.stop();
  }
});

test('state survives a restart through the JSON store', async () => {
  const s = await startServer();
  try {
    await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'sms:received', payload: { sender: '+15550100', message: 'persist me' } }),
    });
  } finally {
    await s.stop();
  }
  const config = createConfig({ DATA_DIR: s.dataDir, TZ_NAME: 'UTC' });
  const app = createApp({
    config,
    seed: { threads: [], contacts: [] },
    logger: { log() {}, warn() {}, error() {} },
  });
  await new Promise((resolve) => app.listen(0, '127.0.0.1', resolve));
  try {
    const base = `http://127.0.0.1:${app.address().port}`;
    const state = await (await fetch(`${base}/api/state`)).json();
    assert.equal(state.threads.length, 1);
    assert.equal(state.threads[0].messages[0].text, 'persist me');
  } finally {
    app.broadcastState = () => {};
    await new Promise((resolve) => app.close(resolve));
  }
});

test('base path mounting serves the app and the API under /petros-call', async () => {
  const distDir = tempDir('dist');
  fs.writeFileSync(path.join(distDir, 'index.html'), '<!doctype html><title>Relay</title>');
  const s = await startServer({ BASE_PATH: '/petros-call', DIST_DIR: distDir });
  try {
    const redirect = await fetch(`${s.base}/petros-call`, { redirect: 'manual' });
    assert.equal(redirect.status, 308);
    assert.equal(redirect.headers.get('location'), '/petros-call/');

    const page = await fetch(`${s.base}/petros-call/`);
    assert.equal(page.status, 200);
    assert.match(await page.text(), /Relay/);

    const health = await (await fetch(`${s.base}/petros-call/api/health`)).json();
    assert.equal(health.service, 'petros-call');

    const outside = await fetch(`${s.base}/api/health`);
    assert.equal(outside.status, 404);

    const spaFallback = await fetch(`${s.base}/petros-call/messages`);
    assert.equal(spaFallback.status, 200);
  } finally {
    await s.stop();
  }
});

test('SSE stream pushes state events after an inbound SMS', async () => {
  const s = await startServer();
  try {
    const controller = new AbortController();
    const stream = await fetch(`${s.base}/api/events`, { signal: controller.signal });
    assert.equal(stream.headers.get('content-type'), 'text/event-stream; charset=utf-8');
    const reader = stream.body.getReader();
    const decoder = new TextDecoder();

    await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'sms:received', payload: { sender: '+15559999', message: 'live update' } }),
    });

    let text = '';
    const deadline = Date.now() + 3000;
    while (Date.now() < deadline && !text.includes('live update')) {
      const { value, done } = await reader.read();
      if (done) break;
      text += decoder.decode(value, { stream: true });
    }
    controller.abort();
    assert.match(text, /event: state/);
    assert.match(text, /live update/);
  } finally {
    await s.stop();
  }
});
