// End-to-end tests for the Petros Call server (node --test).
import assert from 'node:assert/strict';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import os from 'node:os';
import path from 'node:path';
import net from 'node:net';
import test from 'node:test';
import { createApp, createConfig } from './app.mjs';
import { createFrameReader } from './audio.mjs';
import { pairCode } from './pairing.mjs';

function tempDir(prefix) {
  return fs.mkdtempSync(path.join(os.tmpdir(), `petros-call-${prefix}-`));
}

async function startServer(env = {}, { seed, apnsSender } = {}) {
  const dataDir = tempDir('data');
  const config = createConfig({ DATA_DIR: dataDir, TZ_NAME: 'UTC', ...env });
  const app = createApp({
    config,
    seed: seed ?? { threads: [], contacts: [{ id: 'c1', name: 'Elena Rostova', phone: '+1 (415) 555-0142' }] },
    contacts: seed?.contacts ?? [{ id: 'c1', name: 'Elena Rostova', phone: '+1 (415) 555-0142' }],
    apnsSender,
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

function sign(secret, body, timestamp = Math.floor(Date.now() / 1000)) {
  const signature = crypto
    .createHmac('sha256', secret)
    .update(body)
    .update(String(timestamp))
    .digest('hex');
  return { timestamp: String(timestamp), signature };
}

// Raw WebSocket client for the audio relay tests (RFC 6455 over net.Socket).
function maskedFrame(opcode, payload) {
  const body = Buffer.isBuffer(payload) ? payload : Buffer.from(payload);
  const mask = crypto.randomBytes(4);
  const masked = Buffer.from(body);
  for (let i = 0; i < masked.length; i += 1) masked[i] ^= mask[i % 4];
  let header;
  if (body.length < 126) {
    header = Buffer.from([0x80 | opcode, 0x80 | body.length]);
  } else {
    header = Buffer.alloc(4);
    header[0] = 0x80 | opcode;
    header[1] = 0x80 | 126;
    header.writeUInt16BE(body.length, 2);
  }
  return Buffer.concat([header, mask, masked]);
}

function connectAudio(port, query) {
  return new Promise((resolve, reject) => {
    const sock = net.connect(port, '127.0.0.1', () => {
      const key = crypto.randomBytes(16).toString('base64');
      sock.write(
        `GET ${query} HTTP/1.1\r\nHost: 127.0.0.1\r\nUpgrade: websocket\r\nConnection: Upgrade\r\n` +
          `Sec-WebSocket-Key: ${key}\r\nSec-WebSocket-Version: 13\r\n\r\n`,
      );
    });
    let buffered = Buffer.alloc(0);
    let upgraded = false;
    const client = {
      sock,
      frames: [],
      closed: false,
      sendBinary(bytes) {
        sock.write(maskedFrame(0x2, Buffer.from(bytes)));
      },
      close() {
        client.closed = true;
        sock.destroy();
      },
    };
    const onFrame = (opcode, payload) => client.frames.push({ opcode, payload });
    const readFrames = createFrameReader(onFrame);
    sock.on('data', (chunk) => {
      buffered = Buffer.concat([buffered, chunk]);
      if (!upgraded) {
        const idx = buffered.indexOf('\r\n\r\n');
        if (idx === -1) return;
        const head = buffered.subarray(0, idx).toString();
        buffered = buffered.subarray(idx + 4);
        if (!/^HTTP\/1\.1 101/.test(head)) {
          sock.destroy();
          reject(new Error(head.split('\r\n')[0]));
          return;
        }
        upgraded = true;
        resolve(client);
      }
      if (upgraded && buffered.length) {
        readFrames(buffered);
        buffered = Buffer.alloc(0);
      }
    });
    sock.on('error', reject);
    sock.on('close', () => {
      if (!upgraded) reject(new Error('connection closed before the upgrade completed'));
    });
  });
}

const SEEDED_THREAD = {
  id: 'th-seed',
  name: 'Elena Rostova',
  phone: '+1 (415) 555-0142',
  pinned: true,
  unreadCount: 1,
  lastTimestamp: '3:16 PM',
  routeMode: 'server-routed',
  messages: [{ id: 'm-1', sender: 'them', text: 'Seeded demo message', timestamp: '3:16 PM' }],
};

test('health and state start empty and report demo mode', async () => {
  const s = await startServer();
  try {
    const health = await json(await fetch(`${s.base}/api/health`));
    assert.equal(health.status, 200);
    assert.equal(health.body.service, 'petros-call');
    assert.equal(health.body.gateway.configured, false);
    assert.equal(health.body.threads, undefined, 'public health must not leak message counts');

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

test('webhook signature follows SMS Gateway: X-Signature = HMAC(rawBody + X-Timestamp)', async () => {
  const s = await startServer({ WEBHOOK_SECRET: 's3cret' });
  try {
    const body = JSON.stringify({ event: 'sms:received', payload: { sender: '+15550001', message: 'hi' } });
    const post = (headers) =>
      fetch(`${s.base}/api/inbox`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...headers },
        body,
      });

    assert.equal((await post({})).status, 401, 'unsigned request is rejected');
    assert.equal(
      (await post({ 'x-signature': crypto.createHmac('sha256', 's3cret').update(body).digest('hex') })).status,
      401,
      'a signature without the timestamp header is not valid',
    );

    const valid = sign('s3cret', body);
    assert.equal(
      (await post({ 'x-signature': valid.signature, 'x-timestamp': valid.timestamp })).status,
      200,
      'the official signed request is accepted',
    );

    const stale = sign('s3cret', body, Math.floor(Date.now() / 1000) - 3600);
    assert.equal(
      (await post({ 'x-signature': stale.signature, 'x-timestamp': stale.timestamp })).status,
      401,
      'an old timestamp is rejected (replay protection)',
    );

    const wrong = sign('other', body);
    assert.equal((await post({ 'x-signature': wrong.signature, 'x-timestamp': wrong.timestamp })).status, 401);

    assert.equal((await post({ 'x-petros-secret': 's3cret' })).status, 200, 'manual forwarders can use the header');
  } finally {
    await s.stop();
  }
});

test('API token protects state, send, threads and devices', async () => {
  const s = await startServer({ API_TOKEN: 'tok_123' }, { seed: { threads: [SEEDED_THREAD], contacts: [] } });
  try {
    assert.equal((await fetch(`${s.base}/api/state`)).status, 401);
    assert.equal((await fetch(`${s.base}/api/health`)).status, 200, 'health stays public');
    assert.equal(
      (await fetch(`${s.base}/api/send`, { method: 'POST', body: JSON.stringify({ threadId: 'th-seed', text: 'x' }) })).status,
      401,
    );
    assert.equal(
      (await fetch(`${s.base}/api/devices`, { method: 'POST', body: JSON.stringify({ token: 't' }) })).status,
      401,
    );
    assert.equal((await fetch(`${s.base}/api/threads/th-seed`, { method: 'DELETE' })).status, 401);

    const bearer = await fetch(`${s.base}/api/state`, { headers: { authorization: 'Bearer tok_123' } });
    assert.equal(bearer.status, 200);
    assert.equal((await bearer.json()).auth.required, true);

    const header = await fetch(`${s.base}/api/state`, { headers: { 'x-petros-token': 'tok_123' } });
    assert.equal(header.status, 200);

    const cookie = await fetch(`${s.base}/api/state`, { headers: { cookie: 'other=1; petros_token=tok_123' } });
    assert.equal(cookie.status, 200, 'the cookie is accepted so EventSource can authenticate');

    const query = await fetch(`${s.base}/api/state?token=tok_123`);
    assert.equal(query.status, 200);

    const wrong = await fetch(`${s.base}/api/state`, { headers: { authorization: 'Bearer nope' } });
    assert.equal(wrong.status, 401);

    // The webhook is authenticated by its signature, not by the web API token.
    const inbound = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ event: 'sms:received', payload: { sender: '+1555777', message: 'webhook ok' } }),
    });
    assert.equal(inbound.status, 200);
  } finally {
    await s.stop();
  }
});

test('the 6-digit pair code unlocks the API and signs webhooks; wrong guesses are rate limited', async () => {
  const s = await startServer({ PAIR_CODE: '482913', AUTH_FAIL_LIMIT: '4', AUTH_FAIL_WINDOW_SEC: '60' });
  try {
    const state = await fetch(`${s.base}/api/state`, { headers: { authorization: 'Bearer 482913' } });
    assert.equal(state.status, 200);
    assert.equal((await state.json()).auth.required, true);
    assert.equal((await fetch(`${s.base}/api/state?code=482913`)).status, 200, '?code= works for links');
    assert.equal(
      (await fetch(`${s.base}/api/state`, { headers: { cookie: 'petros_token=482913' } })).status,
      200,
      'the cookie works for the event stream',
    );

    const body = JSON.stringify({
      event: 'sms:received',
      payload: { messageId: 'pair-1', sender: '+15551230000', message: 'from pair code' },
    });
    const valid = sign('482913', body);
    const webhook = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-timestamp': valid.timestamp, 'x-signature': valid.signature },
      body,
    });
    assert.equal(webhook.status, 200, 'the phone signs with the same 6-digit code');

    for (let i = 0; i < 4; i += 1) {
      const wrong = await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer 00000${i}` } });
      assert.equal(wrong.status, 401);
    }
    const blocked = await fetch(`${s.base}/api/state`, { headers: { authorization: 'Bearer 482913' } });
    assert.equal(blocked.status, 429, 'after the limit even the right code waits');
    const blockedWebhook = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body,
    });
    assert.equal(blockedWebhook.status, 429);
  } finally {
    await s.stop();
  }
});

test('a phone pairs the web app with its rotating 6-digit code; each session sees only its own phone', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const signDevice = (secret, body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'x-timestamp': timestamp, 'x-signature': signature };
  };
  const register = (deviceId, secret) =>
    fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'Test phone' }),
    });
  const pair = (code) =>
    fetch(`${s.base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code }),
    });
  try {
    assert.equal((await fetch(`${s.base}/api/state`, { headers: { authorization: 'Bearer unknown-session' } })).status, 401);

    const secret = 'a'.repeat(32);
    assert.equal((await register('android-abc12345', secret)).status, 200);

    // Events leave the phone signed with the phone's own secret.
    const smsBody = JSON.stringify({
      event: 'sms:received',
      deviceId: 'android-abc12345',
      payload: { messageId: 'pair-sms-1', sender: '+15551112222', message: 'hello from phone' },
    });
    const sms = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signDevice(secret, smsBody) },
      body: smsBody,
    });
    assert.equal(sms.status, 200);
    const callBody = JSON.stringify({
      event: 'call:incoming',
      deviceId: 'android-abc12345',
      payload: { callId: 'pair-call-1', number: '+15551113333' },
    });
    const call = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signDevice(secret, callBody) },
      body: callBody,
    });
    assert.equal(call.status, 200);

    // A different phone pairs with its own code and cannot see the first phone's inbox.
    const otherSecret = 'b'.repeat(32);
    await register('android-zzz99999', otherSecret);
    const otherPair = await (await pair(pairCode(otherSecret))).json();
    assert.equal(otherPair.ok, true);
    const otherState = await (
      await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${otherPair.token}` } })
    ).json();
    assert.equal(otherState.threads.length, 0);
    assert.equal(otherState.calls.length, 0);

    // A wrong code is rejected.
    assert.equal((await pair('000000')).status, 401);

    // Typing the phone's live code pairs the web app with it.
    const paired = await pair(pairCode(secret));
    assert.equal(paired.status, 200);
    const session = await paired.json();
    assert.equal(session.deviceId, 'android-abc12345');

    const state = await (
      await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${session.token}` } })
    ).json();
    assert.equal(state.paired, true);
    assert.equal(state.threads.length, 1);
    assert.equal(state.threads[0].messages[0].text, 'hello from phone');
    assert.equal(state.calls.length, 1);
    assert.equal(state.calls[0].durationSec, 0);

    const threadId = state.threads[0].id;
    const foreign = await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${otherPair.token}` },
      body: JSON.stringify({ threadId, text: 'not mine' }),
    });
    assert.equal(foreign.status, 404);
    const mine = await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${session.token}` },
      body: JSON.stringify({ threadId, text: 'reply from web' }),
    });
    assert.equal(mine.status, 200);

    // Unpairing ends the session on the server as well.
    const logout = await fetch(`${s.base}/api/pair/logout`, {
      method: 'POST',
      headers: { authorization: `Bearer ${session.token}` },
    });
    assert.equal(logout.status, 200);
    assert.equal(
      (await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${session.token}` } })).status,
      401,
    );
    assert.equal(
      (await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${otherPair.token}` } })).status,
      200,
      'another phone session stays paired',
    );
  } finally {
    await s.stop();
  }
});

test('history import fills the paired inbox with old SMS and the call log, without duplicates', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = 'c'.repeat(32);
  const deviceId = 'android-history1';
  const signBody = (body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'x-timestamp': timestamp, 'x-signature': signature };
  };
  const post = async (payload) => {
    const body = JSON.stringify(payload);
    return fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signBody(body) },
      body,
    });
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'History phone' }),
    });

    const smsImport = {
      event: 'sms:import',
      deviceId,
      payload: {
        messages: [
          { id: '1', sender: '+15551110000', message: 'old question', at: 1700000000000, direction: 'in' },
          { id: '2', sender: '+15551110000', message: 'old answer', at: 1700000060000, direction: 'out' },
        ],
      },
    };
    const first = await (await post(smsImport)).json();
    assert.equal(first.ok, true);
    assert.equal(first.imported, 2);
    const again = await (await post(smsImport)).json();
    assert.equal(again.imported, 0, 'importing the same history twice adds nothing');
    assert.equal(again.skipped, 2);

    const callImport = {
      event: 'call:import',
      deviceId,
      payload: {
        calls: [
          { id: 7, number: '+15551110000', direction: 'missed', at: 1700000100000, durationSec: 0 },
          { id: 8, number: '+15552220000', direction: 'outgoing', at: 1700000200000, durationSec: 55 },
        ],
      },
    };
    const calls = await (await post(callImport)).json();
    assert.equal(calls.imported, 2);
    assert.equal((await (await post(callImport)).json()).imported, 0);

    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    const state = await (
      await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${pair.token}` } })
    ).json();
    assert.equal(state.threads.length, 1);
    const messages = state.threads[0].messages;
    assert.equal(messages.length, 2);
    assert.equal(messages[0].sender, 'them');
    assert.equal(messages[0].text, 'old question');
    assert.equal(messages[1].sender, 'me');
    assert.equal(messages[1].status, 'Delivered');
    assert.equal(state.calls.length, 2);
    const missed = state.calls.find((c) => c.direction === 'missed');
    assert.ok(missed);
    const outgoing = state.calls.find((c) => c.direction === 'outgoing');
    assert.equal(outgoing.durationSec, 55);
  } finally {
    await s.stop();
  }
});

test('outbound SMS and calls from the web app are queued for the paired Android phone', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = 'd'.repeat(32);
  const deviceId = 'android-outbound1';
  const signDevice = (key, body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', key).update(body).update(timestamp).digest('hex');
    return { 'x-timestamp': timestamp, 'x-signature': signature };
  };
  const signedPost = (pathname, payload, key = secret) => {
    const body = JSON.stringify(payload);
    return fetch(`${s.base}${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signDevice(key, body) },
      body,
    });
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'Outbound phone' }),
    });
    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    const auth = { authorization: `Bearer ${pair.token}`, 'content-type': 'application/json' };

    await signedPost('/api/inbox', {
      event: 'sms:import',
      deviceId,
      payload: {
        messages: [{ id: '1', sender: '+15551230000', message: 'old message', at: 1700000000000, direction: 'in' }],
      },
    });
    const initial = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    const threadId = initial.threads[0].id;

    // Sending from the web app queues the SMS for the phone instead of answering from a gateway.
    const sent = await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ threadId, text: 'from the web' }),
    });
    assert.equal(sent.status, 200);
    const sentBody = await sent.json();
    assert.equal(
      sentBody.threads[0].messages.find((m) => m.text === 'from the web').status,
      'Sending',
      'the message waits until the phone sends it',
    );

    const wrongSecret = await signedPost('/api/commands/poll', { deviceId }, 'e'.repeat(32));
    assert.equal(wrongSecret.status, 401, 'the phone signature is checked on the command channel');

    const polled = await (await signedPost('/api/commands/poll', { deviceId })).json();
    assert.equal(polled.commands.length, 1);
    const smsCommand = polled.commands[0];
    assert.equal(smsCommand.kind, 'sms');
    assert.equal(smsCommand.phone, '+15551230000');
    assert.equal(smsCommand.text, 'from the web');
    assert.equal(
      (await (await signedPost('/api/commands/poll', { deviceId })).json()).commands.length,
      0,
      'a delivered command is not handed out twice',
    );

    const ack = await signedPost('/api/commands/ack', { deviceId, id: smsCommand.id, ok: true });
    assert.equal(ack.status, 200);
    let state = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.equal(
      state.threads.find((t) => t.id === threadId).messages.find((m) => m.text === 'from the web').status,
      'Server-Routed',
    );

    // A command the phone could not run marks the message Failed with its reason.
    await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ threadId, text: 'will fail' }),
    });
    const failing = (await (await signedPost('/api/commands/poll', { deviceId })).json()).commands[0];
    await signedPost('/api/commands/ack', {
      deviceId,
      id: failing.id,
      ok: false,
      error: 'SMS permission is not granted on the phone',
    });
    state = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    const failed = state.threads.find((t) => t.id === threadId).messages.find((m) => m.text === 'will fail');
    assert.equal(failed.status, 'Failed');
    assert.match(failed.error, /permission/);

    // Pairing the call-audio helper from the web app queues an adb-pair command.
    const adbPair = await (
      await fetch(`${s.base}/api/adb/pair`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ code: '123456', port: 37291 }),
      })
    ).json();
    assert.equal(adbPair.queued, true);
    assert.ok(adbPair.commandId);
    const adbCommand = (await (await signedPost('/api/commands/poll', { deviceId })).json()).commands[0];
    assert.equal(adbCommand.kind, 'adb-pair');
    assert.equal(adbCommand.code, '123456');
    assert.equal(adbCommand.port, 37291);
    const delivered = await (
      await fetch(`${s.base}/api/commands/${adbCommand.id}`, { headers: auth })
    ).json();
    assert.equal(delivered.command.status, 'delivered');
    await signedPost('/api/commands/ack', {
      deviceId,
      id: adbCommand.id,
      ok: false,
      error: 'Pairing failed: wrong code',
    });
    const failedAdb = await (
      await fetch(`${s.base}/api/commands/${adbCommand.id}`, { headers: auth })
    ).json();
    assert.equal(failedAdb.command.status, 'failed');
    assert.match(failedAdb.command.error, /wrong code/);

    // Starting a call from the web app queues a dial command with its call id.
    const call = await (
      await fetch(`${s.base}/api/call`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ phone: '+15551230000' }),
      })
    ).json();
    assert.equal(call.queued, true);
    assert.ok(call.callId);
    const callCommand = (await (await signedPost('/api/commands/poll', { deviceId })).json()).commands[0];
    assert.equal(callCommand.kind, 'call');
    assert.equal(callCommand.phone, '+15551230000');
    assert.equal(callCommand.callId, call.callId);
    await signedPost('/api/commands/ack', { deviceId, id: callCommand.id, ok: true });

    // The phone reports the call it placed; it stays an outgoing call with its duration.
    await signedPost('/api/inbox', {
      event: 'call:outgoing',
      deviceId,
      payload: { callId: call.callId, number: '+15551230000', startedAt: '2026-01-01T10:00:00Z', direction: 'outgoing' },
    });
    await signedPost('/api/inbox', {
      event: 'call:ended',
      deviceId,
      payload: { callId: call.callId, answered: true, durationSec: 31, direction: 'outgoing' },
    });
    state = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    const recorded = state.calls.find((c) => c.id === call.callId);
    assert.ok(recorded, 'the call from the web app is in Recents');
    assert.equal(recorded.direction, 'outgoing');
    assert.equal(recorded.durationSec, 31);
  } finally {
    await s.stop();
  }
});

test('a reinstalled phone takes over its old pairing, threads and queue by hardware id', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const oldSecret = 'f'.repeat(32);
  const newSecret = '9'.repeat(32);
  const oldId = 'android-old00001';
  const newId = 'android-new00002';
  const signDevice = (key, body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', key).update(body).update(timestamp).digest('hex');
    return { 'x-timestamp': timestamp, 'x-signature': signature };
  };
  const signedPost = (pathname, payload, key = newSecret) => {
    const body = JSON.stringify(payload);
    return fetch(`${s.base}${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signDevice(key, body) },
      body,
    });
  };
  const register = (deviceId, secret, extra = {}) =>
    fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'Android phone (23028RNCAG)', ...extra }),
    });
  try {
    // The old install (no hardwareId yet) registers, imports a thread and pairs the web app.
    await register(oldId, oldSecret);
    const oldBody = JSON.stringify({
      event: 'sms:import',
      deviceId: oldId,
      payload: {
        messages: [{ id: '1', sender: '+15551230000', message: 'come home', at: 1700000000000, direction: 'in' }],
      },
    });
    await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signDevice(oldSecret, oldBody) },
      body: oldBody,
    });
    const session = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(oldSecret) }),
      })
    ).json();
    const auth = { authorization: `Bearer ${session.token}`, 'content-type': 'application/json' };
    const initial = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    const threadId = initial.threads[0].id;

    // One SMS is queued and goes stale before the phone comes back; a second is fresh.
    await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ threadId, text: 'queued while offline' }),
    });
    const raw = s.app.store.load();
    const staleCommand = raw.commands.find((c) => c.text === 'queued while offline');
    staleCommand.createdAt = new Date(Date.now() - 10 * 60 * 1000).toISOString();
    s.app.store.save();
    await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ threadId, text: 'fresh command' }),
    });

    // The reinstalled app registers with a new token, the same phone name and its hardware id.
    const reinstall = await register(newId, newSecret, { hardwareId: 'hw-abc123456789' });
    assert.equal(reinstall.status, 200);

    // The existing browser session now points at the new phone and still sees the thread.
    const state = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.equal(state.device.id, newId, 'the web session follows the reinstalled phone');
    assert.equal(state.threads.length, 1);
    const messages = state.threads[0].messages;
    const stale = messages.find((m) => m.text === 'queued while offline');
    assert.equal(stale.status, 'Failed', 'an SMS nobody sent before the identity change is reported failed');
    assert.match(stale.error, /offline/);
    assert.equal(messages.find((m) => m.text === 'fresh command').status, 'Sending');

    const devices = s.app.store.listDevices();
    assert.equal(devices.some((d) => d.token === oldId), false, 'the old device token is retired');
    assert.equal(devices.find((d) => d.token === newId).hardwareId, 'hw-abc123456789');

    // The new phone gets the fresh command and the delivery report marks it Delivered.
    const polled = await (await signedPost('/api/commands/poll', { deviceId: newId })).json();
    assert.equal(polled.commands.length, 1);
    assert.equal(polled.commands[0].text, 'fresh command');
    await signedPost('/api/commands/ack', { deviceId: newId, id: polled.commands[0].id, ok: true });
    let after = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.equal(
      after.threads[0].messages.find((m) => m.text === 'fresh command').status,
      'Server-Routed',
    );
    await signedPost('/api/commands/ack', {
      deviceId: newId,
      id: polled.commands[0].id,
      ok: true,
      delivered: true,
    });
    after = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.equal(
      after.threads[0].messages.find((m) => m.text === 'fresh command').status,
      'Delivered',
    );
  } finally {
    await s.stop();
  }
});

test('messages from an alphanumeric sender id stay in one thread, and a reinstall collapses duplicates', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const oldSecret = 'a'.repeat(32);
  const newSecret = 'b'.repeat(32);
  const oldId = 'android-alphaold1';
  const newId = 'android-alphanew2';
  const signDevice = (key, body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', key).update(body).update(timestamp).digest('hex');
    return { 'x-timestamp': timestamp, 'x-signature': signature };
  };
  const signedPost = (pathname, payload, key) => {
    const body = JSON.stringify(payload);
    return fetch(`${s.base}${pathname}`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signDevice(key, body) },
      body,
    });
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: oldId, secret: oldSecret, name: 'Android phone (23028RNCAG)' }),
    });
    // Three messages from the same sender id create one thread, not three.
    for (const [index, message] of ['one', 'two', 'three'].entries()) {
      await signedPost(
        '/api/inbox',
        {
          event: 'sms:import',
          deviceId: oldId,
          payload: {
            messages: [
              {
                id: `${1700000000000 + index * 1000}-ADLIRAN-${index + 1}`,
                sender: 'ADLIRAN',
                message,
                at: 1700000000000 + index * 1000,
                direction: 'in',
              },
            ],
          },
        },
        oldSecret,
      );
    }
    await signedPost(
      '/api/inbox',
      {
        event: 'sms:received',
        deviceId: oldId,
        payload: { messageId: '1700000003000-ADLIRAN-9', sender: 'ADLIRAN', message: 'four' },
      },
      oldSecret,
    );
    let state = await (
      await fetch(`${s.base}/api/state`, { headers: { authorization: 'Bearer 999999' } })
    ).json();
    assert.equal(state.threads.length, 1, 'the alphanumeric sender id maps to one conversation');
    assert.equal(state.threads[0].messages.length, 4);

    // Simulate the duplicates an older build created: a second thread for the same sender.
    const raw = s.app.store.load();
    raw.threads.push({
      id: 'th-duplicate1',
      deviceId: oldId,
      name: 'ADLIRAN',
      phone: 'ADLIRAN',
      pinned: false,
      unreadCount: 0,
      lastTimestamp: 'x',
      routeMode: 'server-routed',
      messages: [{ id: 'm-1700000010000-ADLIRAN-1', sender: 'them', text: 'five', timestamp: 'x' }],
    });
    s.app.store.save();

    // The reinstalled phone registers with a new token and a hardware id: the old
    // device's threads move over and the duplicate threads collapse into one.
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId: newId, secret: newSecret, name: 'Android phone (23028RNCAG)', hardwareId: 'hw-alpha1' }),
    });
    for (const [index, message] of ['one', 'two', 'three'].entries()) {
      await signedPost(
        '/api/inbox',
        {
          event: 'sms:import',
          deviceId: newId,
          payload: {
            messages: [
              {
                id: `${1700000000000 + index * 1000}-ADLIRAN-${index + 1}`,
                sender: 'ADLIRAN',
                message,
                at: 1700000000000 + index * 1000,
                direction: 'in',
              },
            ],
          },
        },
        newSecret,
      );
    }
    state = await (
      await fetch(`${s.base}/api/state`, { headers: { authorization: 'Bearer 999999' } })
    ).json();
    assert.equal(state.threads.length, 1, 'duplicates collapse into one conversation on the new phone');
    assert.deepEqual(
      state.threads[0].messages.map((m) => m.text),
      ['one', 'two', 'three', 'four', 'five'],
      'duplicate messages are kept once, in order, and live ones are kept',
    );
  } finally {
    await s.stop();
  }
});

test('the phone address book syncs to the paired web app', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = 'e'.repeat(32);
  const deviceId = 'android-contacts1';
  const signDevice = (body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'x-timestamp': timestamp, 'x-signature': signature };
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'Contacts phone' }),
    });
    const unsigned = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        event: 'contacts:import',
        deviceId,
        payload: { contacts: [{ name: 'Sara', phone: '+15550001111' }] },
      }),
    });
    assert.equal(unsigned.status, 401, 'the address book is only accepted signed by the phone');

    const body = JSON.stringify({
      event: 'contacts:import',
      deviceId,
      payload: {
        contacts: [
          { name: 'Sara', phone: '+15550001111' },
          { name: 'Sara again', phone: '+1 555 000 1111' },
          { name: 'Reza', phone: '+15550002222' },
          { name: '', phone: '+15550003333' },
        ],
      },
    });
    const upload = await fetch(`${s.base}/api/inbox`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', ...signDevice(body) },
      body,
    });
    assert.equal(upload.status, 200);
    assert.equal((await upload.json()).imported, 3, 'the duplicate phone number updates the same contact');

    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    const state = await (
      await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${pair.token}` } })
    ).json();
    assert.deepEqual(
      state.contacts.map((contact) => contact.name),
      ['Reza', 'Sara again'],
      'the paired web app gets the phone contacts sorted by name, one per number',
    );
    assert.equal(state.contacts[0].phone, '+15550002222');
  } finally {
    await s.stop();
  }
});

test('live call audio is relayed between the paired phone and the web app', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = 'f'.repeat(32);
  const deviceId = 'android-audio1';
  const port = Number(new URL(s.base).port);
  let phone;
  let web;
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'Audio phone' }),
    });
    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();

    await assert.rejects(
      connectAudio(port, `/api/audio?deviceId=${deviceId}&role=web`),
      /401/,
      'an unauthenticated socket is refused',
    );

    phone = await connectAudio(port, `/api/audio?deviceId=${deviceId}&secret=${secret}&role=phone`);
    web = await connectAudio(port, `/api/audio?deviceId=${deviceId}&token=${pair.token}&role=web`);

    const wait = async (client, predicate, label) => {
      const deadline = Date.now() + 3000;
      while (Date.now() < deadline) {
        const found = client.frames.find(predicate);
        if (found) return found;
        await new Promise((resolve) => setTimeout(resolve, 20));
      }
      throw new Error(`timed out waiting for ${label}`);
    };

    await wait(web, (frame) => frame.opcode === 0x1 && String(frame.payload).includes('"ready"'), 'ready');
    phone.sendBinary([1, 2, 3, 4]);
    const toWeb = await wait(web, (frame) => frame.opcode === 0x2, 'phone audio');
    assert.deepEqual([...toWeb.payload], [1, 2, 3, 4]);

    web.sendBinary([9, 8, 7]);
    const toPhone = await wait(phone, (frame) => frame.opcode === 0x2, 'web audio');
    assert.deepEqual([...toPhone.payload], [9, 8, 7]);

    // A session cannot join another phone's audio room.
    await assert.rejects(
      connectAudio(port, `/api/audio?deviceId=android-other&token=${pair.token}&role=web`),
      /401/,
    );
  } finally {
    phone?.close();
    web?.close();
    await s.stop();
  }
});

test('call actions and local transport URLs reach the paired phone', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = 'c'.repeat(32);
  const deviceId = 'android-local1';
  const signDevice = (body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'x-timestamp': timestamp, 'x-signature': signature };
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        secret,
        name: 'Local phone',
        localUrls: ['http://192.168.1.20:8090'],
      }),
    });
    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    const state = await (
      await fetch(`${s.base}/api/state`, { headers: { authorization: `Bearer ${pair.token}` } })
    ).json();
    assert.deepEqual(state.device.localUrls, ['http://192.168.1.20:8090']);

    const answer = await fetch(`${s.base}/api/call/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${pair.token}` },
      body: JSON.stringify({ action: 'answer' }),
    });
    assert.equal(answer.status, 200);
    assert.equal((await answer.json()).queued, true);

    const body = JSON.stringify({ deviceId });
    const poll = await (
      await fetch(`${s.base}/api/commands/poll`, {
        method: 'POST',
        headers: { 'content-type': 'application/json', ...signDevice(body) },
        body,
      })
    ).json();
    assert.equal(poll.commands[0].kind, 'call-answer');

    const bad = await fetch(`${s.base}/api/call/action`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', authorization: `Bearer ${pair.token}` },
      body: JSON.stringify({ action: 'explode' }),
    });
    assert.equal(bad.status, 400);
  } finally {
    await s.stop();
  }
});

test('the Bluetooth transport address is published and the ringing call is visible in state', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = 'b'.repeat(32);
  const deviceId = 'android-bt1';
  const signDevice = (body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'content-type': 'application/json', 'x-timestamp': timestamp, 'x-signature': signature };
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        secret,
        name: 'Bluetooth phone',
        localUrls: ['http://192.168.1.20:8090', 'http://192.168.44.1:8090'],
        bluetoothUrls: ['http://192.168.44.1:8090'],
      }),
    });
    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    const auth = { authorization: `Bearer ${pair.token}` };
    const state = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.deepEqual(state.device.bluetoothUrls, ['http://192.168.44.1:8090']);
    assert.equal(state.activeCall ?? null, null, 'no call is ringing yet');

    const signAndPost = async (event, payload) => {
      const body = JSON.stringify({ event, deviceId, payload });
      const res = await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(body), body });
      assert.equal(res.status, 200);
      return res.json();
    };

    const ringing = await signAndPost('call:incoming', {
      callId: 'call-bt-ring',
      number: '+15551230000',
      startedAt: new Date().toISOString(),
      direction: 'incoming',
    });
    assert.equal(ringing.ok, true);
    const duringRing = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.equal(duringRing.activeCall.ringing, true);
    assert.equal(duringRing.activeCall.phone, '+15551230000');

    await signAndPost('call:ended', {
      callId: 'call-bt-ring',
      number: '+15551230000',
      answered: true,
      durationSec: 4,
      direction: 'incoming',
    });
    const afterEnd = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.equal(afterEnd.activeCall ?? null, null, 'the ended call is no longer active');
    const call = afterEnd.calls.find((item) => item.id === 'call-bt-ring');
    assert.equal(call.durationSec, 4);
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

test('send uses the documented gateway API: POST /3rdparty/v1/messages with textMessage', async () => {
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
    assert.equal(captured[0].url, '/3rdparty/v1/messages');
    assert.equal(captured[0].auth, 'Basic ' + Buffer.from('petros:pw').toString('base64'));
    assert.deepEqual(captured[0].body, {
      textMessage: { text: 'Real SMS' },
      phoneNumbers: ['+1 (415) 555-0142'],
      withDeliveryReport: true,
      simNumber: 1,
    });
    assert.equal(state.sendError, undefined);

    const thread = state.threads.find((t) => t.id === opened.threadId);
    assert.equal(thread.messages[0].status, 'Server-Routed');

    await new Promise((resolve) => setTimeout(resolve, 2000));
    const later = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(later.threads.find((t) => t.id === opened.threadId).messages.length, 1);
  } finally {
    await s.stop();
    await new Promise((resolve) => gatewayServer.close(resolve));
  }
});

test('gateway errors mark the message Failed and are returned to the client', async () => {
  const seenAuth = [];
  const gatewayServer = http.createServer((req, res) => {
    seenAuth.push(req.headers.authorization);
    req.resume();
    req.on('end', () => {
      res.writeHead(401, { 'content-type': 'application/json' });
      res.end(JSON.stringify({ message: 'invalid credentials' }));
    });
  });
  await new Promise((resolve) => gatewayServer.listen(0, '127.0.0.1', resolve));
  const gatewayPort = gatewayServer.address().port;

  const s = await startServer({
    SMS_GATEWAY_URL: `http://127.0.0.1:${gatewayPort}`,
    SMS_GATEWAY_TOKEN: 'jwt-token',
  });
  try {
    const opened = await (
      await fetch(`${s.base}/api/threads`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ name: 'Elena Rostova', phone: '+1 (415) 555-0142' }),
      })
    ).json();

    const result = await (
      await fetch(`${s.base}/api/send`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ threadId: opened.threadId, text: 'Will fail' }),
      })
    ).json();

    assert.match(result.sendError, /401/);
    assert.equal(seenAuth[0], 'Bearer jwt-token', 'the JWT is sent as a bearer token');
    const message = result.threads.find((t) => t.id === opened.threadId).messages[0];
    assert.equal(message.status, 'Failed');
    assert.match(message.error, /invalid credentials/);
  } finally {
    await s.stop();
    await new Promise((resolve) => gatewayServer.close(resolve));
  }
});

test('APNs pushes honour the device sandbox flag and fall back to the other environment', async () => {
  const pushes = [];
  const apnsSender = {
    configured: true,
    async send(token, options) {
      pushes.push({ token, ...options });
      if (options.sandbox === false && pushes.length === 1) {
        return { ok: false, status: 400, reason: 'BadDeviceToken', sandbox: false };
      }
      return { ok: true, status: 200, sandbox: options.sandbox };
    },
  };
  const s = await startServer({}, { apnsSender });
  try {
    await fetch(`${s.base}/api/devices`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ token: 'dev-token', platform: 'ios', sandbox: false }),
    });

    const inbound = (message) =>
      fetch(`${s.base}/api/inbox`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ event: 'sms:received', payload: { sender: '+15550002', message } }),
      });

    await inbound('first');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(pushes.length, 2, 'production rejected the token, sandbox was retried');
    assert.equal(pushes[0].sandbox, false);
    assert.equal(pushes[1].sandbox, true);

    const stored = s.app.store.listDevices()[0];
    assert.equal(stored.sandbox, true, 'the working environment is remembered');

    await inbound('second');
    await new Promise((resolve) => setTimeout(resolve, 50));
    assert.equal(pushes.length, 3);
    assert.equal(pushes[2].sandbox, true, 'the next push goes straight to sandbox');
  } finally {
    await s.stop();
  }
});

test('demo conversations are removed once the SMS gateway is connected', async () => {
  const demo = await startServer({}, { seed: { threads: [SEEDED_THREAD], contacts: [] } });
  try {
    const state = await (await fetch(`${demo.base}/api/state`)).json();
    assert.equal(state.threads.length, 1, 'demo mode keeps the seeded conversations');
    assert.equal(state.threads[0].seeded, undefined, 'the seed marker is internal');
  } finally {
    await demo.stop();
  }

  const live = await startServer(
    { SMS_GATEWAY_URL: 'https://api.sms-gate.app', SMS_GATEWAY_USER: 'u', SMS_GATEWAY_PASS: 'p' },
    { seed: { threads: [SEEDED_THREAD], contacts: [] } },
  );
  try {
    const state = await (await fetch(`${live.base}/api/state`)).json();
    assert.equal(state.demo, false);
    assert.equal(state.threads.length, 0, 'seeded demo threads are purged when the gateway is configured');
  } finally {
    await live.stop();
  }
});

test('thread mutations: pin, read, delete and device registration', async () => {
  const s = await startServer({}, { seed: { threads: [SEEDED_THREAD], contacts: [] } });
  try {
    const pinned = await (await fetch(`${s.base}/api/threads/th-seed/pin`, { method: 'POST' })).json();
    assert.equal(pinned.threads[0].pinned, false);

    const read = await (await fetch(`${s.base}/api/threads/th-seed/read`, { method: 'POST' })).json();
    assert.equal(read.threads[0].unreadCount, 0);

    const device = await (
      await fetch(`${s.base}/api/devices`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'apns-token-1', platform: 'ios', sandbox: true }),
      })
    ).json();
    assert.equal(device.devices, 1);
    assert.equal(s.app.store.listDevices()[0].sandbox, true);

    const removed = await (await fetch(`${s.base}/api/threads/th-seed`, { method: 'DELETE' })).json();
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

test('call events from the Android app are stored as answered or missed calls', async () => {
  const s = await startServer();
  try {
    const post = (body) =>
      fetch(`${s.base}/api/inbox`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify(body),
      });

    const ringing = await post({
      event: 'call:incoming',
      payload: { callId: 'call-a', number: '+1 (415) 555-0142', startedAt: '2026-12-27T10:00:00Z' },
    });
    assert.equal(ringing.status, 200);
    let state = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(state.calls.length, 1);
    assert.equal(state.calls[0].name, 'Elena Rostova', 'contact name is resolved from the number');
    assert.equal(state.calls[0].direction, 'incoming');

    const answered = await post({
      event: 'call:ended',
      payload: { callId: 'call-a', endedAt: '2026-12-27T10:00:42Z', answered: true, durationSec: 42 },
    });
    assert.equal(answered.status, 200);
    state = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(state.calls.length, 1);
    assert.equal(state.calls[0].direction, 'incoming');
    assert.equal(state.calls[0].durationSec, 42);

    await post({ event: 'call:incoming', payload: { callId: 'call-b', number: '+15550009999', startedAt: '2026-12-27T11:00:00Z' } });
    const missed = await post({ event: 'call:ended', payload: { callId: 'call-b', answered: false, durationSec: 0 } });
    const missedBody = await missed.json();
    assert.equal(missedBody.direction, 'missed');
    state = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(state.calls.length, 2);
    assert.equal(state.calls.find((c) => c.id === 'call-b').direction, 'missed');

    const bad = await post({ event: 'call:incoming', payload: {} });
    assert.equal(bad.status, 400);

    const removed = await fetch(`${s.base}/api/calls/call-b`, { method: 'DELETE' });
    assert.equal(removed.status, 200);
    state = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(state.calls.length, 1);
  } finally {
    await s.stop();
  }
});

test('a retried inbound SMS with the same messageId is stored once', async () => {
  const s = await startServer();
  try {
    const body = JSON.stringify({
      event: 'sms:received',
      payload: { messageId: 'same-1', sender: '+15550111', message: 'retry me' },
    });
    const post = () =>
      fetch(`${s.base}/api/inbox`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body,
      });
    assert.equal((await post()).status, 200);
    const second = await (await post()).json();
    assert.equal(second.duplicate, true);
    const state = await (await fetch(`${s.base}/api/state`)).json();
    assert.equal(state.threads[0].messages.length, 1);
    assert.equal(state.threads[0].unreadCount, 1);
  } finally {
    await s.stop();
  }
});

test('the Android APK is published at /api/apk without auth', async () => {
  const dir = tempDir('apk');
  const apkPath = path.join(dir, 'petros-call.apk');
  fs.writeFileSync(apkPath, Buffer.from('PK\u0003\u0004fake-apk-bytes'));
  const s = await startServer({ API_TOKEN: 'tok_123', APK_PATH: apkPath });
  try {
    const health = await (await fetch(`${s.base}/api/health`)).json();
    assert.equal(health.apk.available, true);
    assert.equal(health.apk.bytes, fs.statSync(apkPath).size);

    const res = await fetch(`${s.base}/api/apk`);
    assert.equal(res.status, 200);
    assert.equal(res.headers.get('content-type'), 'application/vnd.android.package-archive');
    assert.match(res.headers.get('content-disposition'), /petros-call\.apk/);
    assert.equal((await res.text()).startsWith('PK'), true);
  } finally {
    await s.stop();
  }

  const empty = await startServer({ APK_PATH: path.join(dir, 'missing.apk') });
  try {
    assert.equal((await fetch(`${empty.base}/api/apk`)).status, 404);
    const health = await (await fetch(`${empty.base}/api/health`)).json();
    assert.equal(health.apk.available, false);
  } finally {
    await empty.stop();
  }
});

test('the Windows installer is served from the installers folder with its download name', async () => {
  const dir = tempDir('installer');
  fs.writeFileSync(path.join(dir, 'install-windows.txt'), '@echo install petros call\r\n');
  const s = await startServer({ INSTALLERS_DIR: dir });
  try {
    const res = await fetch(`${s.base}/install-windows.cmd`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition') || '', /install-windows\.cmd/);
    assert.match(await res.text(), /install petros call/);
  } finally {
    await s.stop();
  }

  const empty = await startServer({ INSTALLERS_DIR: path.join(dir, 'missing') });
  try {
    assert.equal((await fetch(`${empty.base}/install-windows.cmd`)).status, 404);
  } finally {
    await empty.stop();
  }
});

test('the iPhone IPA is published at /api/ipa for SideStore', async () => {
  const dir = tempDir('ipa');
  const ipaPath = path.join(dir, 'petros-call.ipa');
  fs.writeFileSync(ipaPath, Buffer.from('PK\u0003\u0004fake-ipa-bytes'));
  const s = await startServer({ API_TOKEN: 'tok_123', IPA_PATH: ipaPath });
  try {
    const health = await (await fetch(`${s.base}/api/health`)).json();
    assert.equal(health.ipa.available, true);
    assert.equal(health.ipa.bytes, fs.statSync(ipaPath).size);
    const res = await fetch(`${s.base}/api/ipa`);
    assert.equal(res.status, 200);
    assert.match(res.headers.get('content-disposition'), /petros-call\.ipa/);
    assert.equal((await res.text()).startsWith('PK'), true);
  } finally {
    await s.stop();
  }
  const missing = await startServer({ IPA_PATH: path.join(dir, 'missing.ipa') });
  try {
    assert.equal((await fetch(`${missing.base}/api/ipa`)).status, 404);
    assert.equal((await (await fetch(`${missing.base}/api/health`)).json()).ipa.available, false);
  } finally {
    await missing.stop();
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

test('the paired phone publishes its SIM cards and the chosen SIM follows each conversation', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = '5'.repeat(32);
  const deviceId = 'android-sim1';
  const signDevice = (body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'content-type': 'application/json', 'x-timestamp': timestamp, 'x-signature': signature };
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({
        deviceId,
        secret,
        name: 'Dual SIM phone',
        model: 'Pixel 8',
        sims: [
          { id: '1', slot: 0, name: 'Irancell', number: '+989120000001' },
          { id: '2', slot: 1, name: 'MCI', number: '+989120000002' },
        ],
      }),
    });
    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    const auth = { authorization: `Bearer ${pair.token}`, 'content-type': 'application/json' };
    const state = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.equal(state.device.model, 'Pixel 8');
    assert.equal(state.device.sims.length, 2);
    assert.deepEqual(state.device.sims.map((sim) => sim.name), ['Irancell', 'MCI']);

    const opened = await (
      await fetch(`${s.base}/api/threads`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ name: 'Sara', phone: '+989121234567' }),
      })
    ).json();
    const threadId = opened.threads[0].id;

    const chosen = await (
      await fetch(`${s.base}/api/threads/${encodeURIComponent(threadId)}/sim`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ sim: '2' }),
      })
    ).json();
    assert.equal(chosen.threads.find((t) => t.id === threadId).sim, '2');

    // A text without an explicit SIM still uses the conversation's saved line.
    await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ threadId, text: 'from the second SIM' }),
    });
    await fetch(`${s.base}/api/call`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ phone: '+989121234567', sim: '1' }),
    });

    const body = JSON.stringify({ deviceId });
    const poll = await (
      await fetch(`${s.base}/api/commands/poll`, {
        method: 'POST',
        headers: signDevice(body),
        body,
      })
    ).json();
    const sms = poll.commands.find((command) => command.kind === 'sms');
    const call = poll.commands.find((command) => command.kind === 'call');
    assert.equal(sms.sim, '2', 'the text uses the SIM remembered for the conversation');
    assert.equal(call.sim, '1', 'the call uses the SIM picked for it');
  } finally {
    await s.stop();
  }
});

test('call audio self-test results are stored per phone model and shown in state', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = '6'.repeat(32);
  const deviceId = 'android-audiochk1';
  const signDevice = (body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'content-type': 'application/json', 'x-timestamp': timestamp, 'x-signature': signature };
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'Test phone', model: 'Pixel 8' }),
    });
    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    const auth = { authorization: `Bearer ${pair.token}` };
    const report = async (payload) => {
      const body = JSON.stringify({ event: 'callaudio:report', deviceId, payload });
      return fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(body), body });
    };

    const passed = await report({ model: 'Pixel 8', android: '14', result: 'pass', rms: 4200 });
    assert.equal(passed.status, 200);
    assert.equal((await report({ model: 'Galaxy A14', android: '13', result: 'fail', rms: 40 })).status, 200);
    // Running the check again on the same model replaces its earlier result.
    assert.equal((await report({ model: 'Pixel 8', android: '14', result: 'weak', rms: 300 })).status, 200);
    assert.equal((await report({ result: 'maybe' })).status, 400);

    const state = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    assert.equal(state.audioChecks.length, 2);
    const pixel = state.audioChecks.find((check) => check.model === 'Pixel 8');
    assert.equal(pixel.result, 'weak');
    assert.equal(pixel.rms, 300);
    const galaxy = state.audioChecks.find((check) => check.model === 'Galaxy A14');
    assert.equal(galaxy.result, 'fail');
  } finally {
    await s.stop();
  }
});

test('an incoming call rings the paired iPhone through a PushKit VoIP push', async () => {
  const voip = [];
  const apnsSender = {
    configured: true,
    send: async () => ({ ok: true, status: 200 }),
    sendVoip: async (token, payload) => {
      voip.push({ token, payload });
      return { ok: true, status: 200, sandbox: payload.sandbox };
    },
  };
  const s = await startServer({ PAIR_CODE: '999999' }, { apnsSender });
  const secret = '7'.repeat(32);
  const deviceId = 'android-callkit1';
  const signDevice = (body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'content-type': 'application/json', 'x-timestamp': timestamp, 'x-signature': signature };
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'CallKit phone' }),
    });
    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    const auth = { authorization: `Bearer ${pair.token}`, 'content-type': 'application/json' };

    assert.equal(
      (await fetch(`${s.base}/api/voip/register`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ token: 'a'.repeat(64) }),
      })).status,
      401,
      'registering a VoIP token needs the paired session',
    );
    const registered = await fetch(`${s.base}/api/voip/register`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ token: 'A'.repeat(64), sandbox: true }),
    });
    assert.equal(registered.status, 200);
    assert.equal(
      (await fetch(`${s.base}/api/voip/register`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ token: 'not-hex' }),
      })).status,
      400,
    );

    const postCall = async (event, payload) => {
      const body = JSON.stringify({ event, deviceId, payload });
      const res = await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(body), body });
      assert.equal(res.status, 200);
      return res.json();
    };
    const ringing = await postCall('call:incoming', {
      callId: 'call-kit-1',
      number: '+15551234567',
      startedAt: new Date().toISOString(),
      direction: 'incoming',
    });
    assert.equal(ringing.ok, true);
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(voip.length, 1, 'one VoIP push is sent for the ringing call');
    assert.equal(voip[0].token, 'a'.repeat(64));
    assert.equal(voip[0].payload.sandbox, true);
    assert.equal(voip[0].payload.event, 'incoming');
    assert.equal(voip[0].payload.phone, '+15551234567');
    assert.equal(voip[0].payload.callId, ringing.callId);

    await postCall('call:ended', {
      callId: 'call-kit-1',
      number: '+15551234567',
      answered: true,
      durationSec: 3,
      direction: 'incoming',
    });
    await new Promise((resolve) => setTimeout(resolve, 10));
    assert.equal(voip.length, 2, 'the end of the call closes the CallKit screen');
    assert.equal(voip[1].payload.event, 'ended');
  } finally {
    await s.stop();
  }
});

test('paired devices exchange ECDH keys and the relay only forwards sealed messages, calls and commands', async () => {
  const s = await startServer({ PAIR_CODE: '999999' });
  const secret = '8'.repeat(32);
  const deviceId = 'android-e2e1';
  const b64url = (buf) => Buffer.from(buf).toString('base64url');
  const phone = crypto.createECDH('prime256v1');
  phone.generateKeys();
  const web = crypto.createECDH('prime256v1');
  web.generateKeys();
  const phonePub = b64url(phone.getPublicKey());
  const webPub = b64url(web.getPublicKey());
  const sharedWeb = crypto.createHash('sha256').update(web.computeSecret(phone.getPublicKey())).digest();
  const sharedPhone = crypto.createHash('sha256').update(phone.computeSecret(web.getPublicKey())).digest();
  assert.deepEqual([...sharedWeb], [...sharedPhone], 'both sides derive the same key');
  const seal = (key, plain) => {
    const iv = crypto.randomBytes(12);
    const cipher = crypto.createCipheriv('aes-256-gcm', key, iv);
    const ct = Buffer.concat([cipher.update(plain, 'utf8'), cipher.final(), cipher.getAuthTag()]);
    return `e1.${b64url(iv)}.${b64url(ct)}`;
  };
  const open = (key, sealed) => {
    const parts = sealed.split('.');
    assert.equal(parts[0], 'e1');
    const data = Buffer.from(parts[2], 'base64url');
    const iv = Buffer.from(parts[1], 'base64url');
    const tag = data.subarray(data.length - 16);
    const ct = data.subarray(0, data.length - 16);
    const decipher = crypto.createDecipheriv('aes-256-gcm', key, iv);
    decipher.setAuthTag(tag);
    return Buffer.concat([decipher.update(ct), decipher.final()]).toString('utf8');
  };
  const signDevice = (body) => {
    const timestamp = String(Math.floor(Date.now() / 1000));
    const signature = crypto.createHmac('sha256', secret).update(body).update(timestamp).digest('hex');
    return { 'content-type': 'application/json', 'x-timestamp': timestamp, 'x-signature': signature };
  };
  try {
    await fetch(`${s.base}/api/pair/register`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ deviceId, secret, name: 'Sealed phone', e2eKey: phonePub }),
    });
    const badKey = await fetch(`${s.base}/api/pair`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify({ code: pairCode(secret), publicKey: 'short' }),
    });
    assert.equal(badKey.status, 400, 'an invalid public key is rejected');

    const pair = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret), deviceId, publicKey: webPub }),
      })
    ).json();
    assert.equal(pair.phoneKey, phonePub, 'the web client receives the phone public key');
    const auth = { authorization: `Bearer ${pair.token}`, 'content-type': 'application/json' };

    const opened = await (
      await fetch(`${s.base}/api/threads`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ name: 'Sealed chat', phone: '+15559000001' }),
      })
    ).json();
    const threadId = opened.threads[0].id;

    // Plaintext is rejected once both keys exist; a sealed body is stored and relayed as-is.
    const plaintextSend = await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ threadId, text: 'readable secret' }),
    });
    assert.equal(plaintextSend.status, 400);
    assert.match((await plaintextSend.json()).error, /encrypted/);
    const sealedText = seal(sharedWeb, 'sealed hello');
    const sent = await fetch(`${s.base}/api/send`, {
      method: 'POST',
      headers: auth,
      body: JSON.stringify({ threadId, text: sealedText, e2e: true }),
    });
    assert.equal(sent.status, 200);
    const afterSend = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    const stored = afterSend.threads.find((t) => t.id === threadId).messages.at(-1);
    assert.equal(stored.text, sealedText);
    assert.equal(stored.e2e, true);
    assert.equal(JSON.stringify(afterSend).includes('sealed hello'), false, 'the server never sees the plaintext');

    assert.equal(
      (await fetch(`${s.base}/api/call`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ phone: '+15559000001' }),
      })).status,
      400,
      'calls need a sealed number too',
    );
    const sealedPhone = seal(sharedWeb, '+15559000001');
    assert.equal(
      (await fetch(`${s.base}/api/call`, {
        method: 'POST',
        headers: auth,
        body: JSON.stringify({ phone: sealedPhone, e2e: true }),
      })).status,
      200,
    );

    const bodyPoll = JSON.stringify({ deviceId });
    const poll = await (
      await fetch(`${s.base}/api/commands/poll`, {
        method: 'POST',
        headers: signDevice(bodyPoll),
        body: bodyPoll,
      })
    ).json();
    assert.equal(poll.peerKey, webPub, 'the phone receives the web client public key');
    const sms = poll.commands.find((c) => c.kind === 'sms');
    assert.equal(sms.text, sealedText);
    assert.equal(sms.e2e, true);
    assert.equal(open(sharedPhone, sms.text), 'sealed hello');
    const call = poll.commands.find((c) => c.kind === 'call');
    assert.equal(call.e2e, true);
    assert.equal(open(sharedPhone, call.phone), '+15559000001');

    // A wrong key cannot open the sealed body, and plaintext from the phone is rejected now.
    const wrong = crypto.createECDH('prime256v1');
    wrong.generateKeys();
    const wrongKey = crypto.createHash('sha256').update(wrong.computeSecret(phone.getPublicKey())).digest();
    assert.throws(() => open(wrongKey, sealedText), 'a wrong key must fail to decrypt');
    const plainBody = JSON.stringify({
      event: 'sms:received',
      deviceId,
      payload: { messageId: 'e2e-in-1', sender: '+15551110000', message: 'plain incoming' },
    });
    const plainIn = await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(plainBody), body: plainBody });
    assert.equal(plainIn.status, 400);
    const sealedInbound = seal(sharedPhone, 'secret incoming');
    const inBody = JSON.stringify({
      event: 'sms:received',
      deviceId,
      payload: { messageId: 'e2e-in-2', sender: '+15551110000', message: sealedInbound, e2e: true },
    });
    const sealedRes = await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(inBody), body: inBody });
    assert.equal(sealedRes.status, 200);
    const badBody = JSON.stringify({
      event: 'sms:received',
      deviceId,
      payload: { messageId: 'e2e-in-3', sender: '+15551110000', message: 'e1.bad', e2e: true },
    });
    assert.equal(
      (await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(badBody), body: badBody })).status,
      400,
      'a malformed sealed body is rejected',
    );

    const sealedNumber = seal(sharedPhone, '+15551234567');
    const callBody = JSON.stringify({
      event: 'call:incoming',
      deviceId,
      payload: {
        callId: 'call-e2e-1',
        number: sealedNumber,
        e2e: true,
        startedAt: new Date().toISOString(),
        direction: 'incoming',
      },
    });
    assert.equal(
      (await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(callBody), body: callBody })).status,
      200,
    );
    // A call answered on the phone updates the live record without ending it.
    const answeredBody = JSON.stringify({
      event: 'call:answered',
      deviceId,
      payload: {
        callId: 'call-e2e-1',
        number: sealedNumber,
        e2e: true,
        answered: true,
        direction: 'incoming',
      },
    });
    assert.equal(
      (await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(answeredBody), body: answeredBody })).status,
      200,
    );
    const sealedState = await (await fetch(`${s.base}/api/state`, { headers: auth })).json();
    const sealedCall = sealedState.calls.find((c) => c.id === 'call-e2e-1');
    assert.equal(sealedCall.e2e, true);
    assert.equal(sealedCall.phone, sealedNumber);
    assert.equal(sealedCall.answered, true);
    assert.equal(sealedCall.endedAt, undefined, 'call:answered keeps the call live');
    assert.equal(sealedState.activeCall?.callId, 'call-e2e-1');
    assert.equal(sealedState.activeCall?.ringing, false);
    assert.equal(open(sharedWeb, sealedCall.phone), '+15551234567');
    const plainCallEnd = JSON.stringify({
      event: 'call:ended',
      deviceId,
      payload: { callId: 'call-e2e-1', number: '+15551234567', answered: true, durationSec: 2 },
    });
    assert.equal(
      (await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(plainCallEnd), body: plainCallEnd })).status,
      400,
    );
    const sealedEnd = JSON.stringify({
      event: 'call:ended',
      deviceId,
      payload: { callId: 'call-e2e-1', number: sealedNumber, e2e: true, answered: true, durationSec: 2 },
    });
    assert.equal(
      (await fetch(`${s.base}/api/inbox`, { method: 'POST', headers: signDevice(sealedEnd), body: sealedEnd })).status,
      200,
    );

    // A session that paired without a key can upload it later.
    const web2 = crypto.createECDH('prime256v1');
    web2.generateKeys();
    const web2Pub = b64url(web2.getPublicKey());
    const pair2 = await (
      await fetch(`${s.base}/api/pair`, {
        method: 'POST',
        headers: { 'content-type': 'application/json' },
        body: JSON.stringify({ code: pairCode(secret) }),
      })
    ).json();
    assert.equal(pair2.phoneKey, phonePub);
    assert.equal(
      (await fetch(`${s.base}/api/e2e/key`, {
        method: 'POST',
        headers: { authorization: `Bearer ${pair2.token}`, 'content-type': 'application/json' },
        body: JSON.stringify({ publicKey: web2Pub }),
      })).status,
      200,
    );
    const poll2 = await (
      await fetch(`${s.base}/api/commands/poll`, {
        method: 'POST',
        headers: signDevice(bodyPoll),
        body: bodyPoll,
      })
    ).json();
    assert.equal(poll2.peerKey, web2Pub);
  } finally {
    await s.stop();
  }
});
