// Petros Call HTTP server: serves the Relay web app and the SMS bridge API.
// Built on node:http only, so the container needs no native modules.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createAudioRooms, handleAudioUpgrade } from './audio.mjs';
import { apnsFromEnv, createApns } from './apns.mjs';
import { gatewayFromEnv, normalizeCallEvent, normalizeInbound, sendSms, verifyWebhookSignature } from './gateway.mjs';
import { pairCode, verifyPairCode } from './pairing.mjs';
import { createStore } from './store.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.webmanifest': 'application/manifest+json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

const TOKEN_COOKIE = 'petros_token';

function normalizeBase(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value === '/') return '';
  return '/' + value.replace(/^\/+|\/+$/g, '');
}

export function createConfig(env = process.env) {
  const dataDir = env.DATA_DIR || path.resolve(process.cwd(), 'data');
  // One 6-digit pair code identifies the owner's web app and phone together:
  // it unlocks the web API and keys the webhook signature. The older separate
  // API_TOKEN / WEBHOOK_SECRET variables still work when PAIR_CODE is absent.
  const pairCode = (env.PAIR_CODE || '').trim();
  return {
    port: Number(env.PORT || 8080),
    host: env.HOST || '0.0.0.0',
    basePath: normalizeBase(env.BASE_PATH),
    dataDir,
    distDir: env.DIST_DIR || fileURLToPath(new URL('../dist/', import.meta.url)),
    installersDir: env.INSTALLERS_DIR || fileURLToPath(new URL('../installers/', import.meta.url)),
    apkPath: env.APK_PATH || path.join(dataDir, 'petros-call.apk'),
    ipaPath: env.IPA_PATH || path.join(dataDir, 'petros-call.ipa'),
    tz: env.TZ_NAME || 'Asia/Tehran',
    gateway: gatewayFromEnv(env),
    apns: apnsFromEnv(env),
    pairCode,
    apiToken: pairCode || (env.API_TOKEN || '').trim(),
    webhookSecret: pairCode || (env.WEBHOOK_SECRET || '').trim(),
    webhookMaxAgeSec: env.WEBHOOK_MAX_AGE_SEC === undefined ? 300 : Number(env.WEBHOOK_MAX_AGE_SEC),
    authFailLimit: env.AUTH_FAIL_LIMIT === undefined ? 20 : Number(env.AUTH_FAIL_LIMIT),
    authFailWindowSec: env.AUTH_FAIL_WINDOW_SEC === undefined ? 300 : Number(env.AUTH_FAIL_WINDOW_SEC),
  };
}

function sendJson(res, status, body) {
  const payload = JSON.stringify(body);
  res.writeHead(status, {
    'content-type': 'application/json; charset=utf-8',
    'content-length': Buffer.byteLength(payload),
    'cache-control': 'no-store',
  });
  res.end(payload);
}

function readBody(req, limit = 1024 * 1024) {
  return new Promise((resolve, reject) => {
    let size = 0;
    const chunks = [];
    req.on('data', (chunk) => {
      size += chunk.length;
      if (size > limit) {
        reject(new Error('payload too large'));
        req.destroy();
        return;
      }
      chunks.push(chunk);
    });
    req.on('end', () => resolve(Buffer.concat(chunks).toString('utf8')));
    req.on('error', reject);
  });
}

async function readJson(req) {
  const raw = await readBody(req);
  if (!raw.trim()) return {};
  try {
    return JSON.parse(raw);
  } catch {
    return null;
  }
}

function parseCookies(header) {
  const out = {};
  for (const part of String(header || '').split(';')) {
    const index = part.indexOf('=');
    if (index === -1) continue;
    const key = part.slice(0, index).trim();
    if (!key) continue;
    try {
      out[key] = decodeURIComponent(part.slice(index + 1).trim());
    } catch {
      out[key] = part.slice(index + 1).trim();
    }
  }
  return out;
}

function safeEqual(a, b) {
  const left = crypto.createHash('sha256').update(String(a)).digest();
  const right = crypto.createHash('sha256').update(String(b)).digest();
  return crypto.timingSafeEqual(left, right);
}

export function requestToken(req, url) {
  const auth = req.headers.authorization || '';
  if (/^Bearer\s+/i.test(auth)) return auth.replace(/^Bearer\s+/i, '').trim();
  if (req.headers['x-petros-token']) return String(req.headers['x-petros-token']).trim();
  if (req.headers['x-petros-code']) return String(req.headers['x-petros-code']).trim();
  const cookies = parseCookies(req.headers.cookie);
  if (cookies[TOKEN_COOKIE]) return cookies[TOKEN_COOKIE];
  if (url && url.searchParams.get('code')) return url.searchParams.get('code').trim();
  if (url && url.searchParams.get('token')) return url.searchParams.get('token').trim();
  return '';
}

export function createApp({ config, seed, contacts = [], logger = console, apnsSender } = {}) {
  const store = createStore({ dataDir: config.dataDir, seed, logger });
  store.applyDeploymentMode({ gatewayConfigured: config.gateway.configured });
  const apns = apnsSender || createApns(config.apns);
  const clients = new Map(); // res -> { deviceId }
  const startedAt = Date.now();

  // End-to-end encryption: sealed values are opaque to the server
  // ("e1.<base64url iv>.<base64url ciphertext+tag>", AES-GCM with the ECDH session key).
  const SEALED_RE = /^e1\.[A-Za-z0-9_-]{8,64}\.[A-Za-z0-9_-]{8,8192}$/;
  const PUBLIC_KEY_RE = /^[A-Za-z0-9_-]{80,130}$/;
  const isSealed = (value) => typeof value === 'string' && SEALED_RE.test(value);
  const isPublicKey = (value) => typeof value === 'string' && PUBLIC_KEY_RE.test(value);
  const e2eActiveFor = (device) => Boolean(device?.e2eKey && store.latestClientKey(device.token));
  const e2eStrictFor = (device) => Boolean(device?.e2eKey && device.peerKeyDelivered);

  const demo = !config.gateway.configured;
  const timeFormatter = new Intl.DateTimeFormat('en-US', {
    timeZone: config.tz,
    hour: 'numeric',
    minute: '2-digit',
  });
  const timeLabel = (when = new Date()) => {
    const date = when instanceof Date ? when : new Date(when);
    return timeFormatter.format(Number.isNaN(date.getTime()) ? new Date() : date);
  };

  // The phone's current call, derived from the call records: the newest call
  // that has not ended yet (and is recent, so an app killed mid-call does not
  // leave the web phone ringing forever).
  const activeCallFor = (deviceId) => {
    const calls = store.listCalls({ deviceId });
    const active = calls.find((call) => !call.endedAt);
    if (!active) return null;
    const started = Date.parse(active.startedAt || '');
    if (!Number.isFinite(started) || Date.now() - started > 5 * 60_000) return null;
    return {
      callId: active.id,
      phone: active.phone,
      direction: active.direction,
      answered: Boolean(active.answered),
      ringing: active.direction === 'incoming' && !active.answered,
    };
  };

  const statePayload = (extra = {}, deviceId = null) => {
    // A master/open session still acts on the latest Android phone, so expose it
    // as the device too: the web audio room and call controls follow the same phone.
    const targetId = deviceId || androidDeviceFor(null)?.token || null;
    return {
      ok: true,
      demo,
      auth: { required: authRequired() },
      paired: Boolean(deviceId),
      device: targetId ? publicDevice(targetId) : null,
      activeCall: activeCallFor(deviceId || targetId),
      gateway: {
        configured: config.gateway.configured,
        mode: config.gateway.configured ? 'android-sms-gateway' : 'demo',
      },
      threads: store.listThreads({ deviceId }).map(({ seeded, ...thread }) => thread),
      calls: store.listCalls({ deviceId }),
      contacts: store.listContacts({ deviceId }),
      audioChecks: store.listAudioChecks({ deviceId }),
      ...extra,
    };
  };

  function publicDevice(deviceId) {
    const device = store.getDevice(deviceId);
    if (!device) return null;
    return {
      id: device.token,
      name: device.name || 'Android phone',
      platform: device.platform || 'android',
      model: device.model || null,
      localUrls: Array.isArray(device.localUrls) ? device.localUrls : [],
      bluetoothUrls: Array.isArray(device.bluetoothUrls) ? device.bluetoothUrls : [],
      sims: Array.isArray(device.sims) ? device.sims : [],
      e2eKey: device.e2eKey || null,
    };
  }

  function writeState(res, payload) {
    res.write(`event: state\ndata: ${JSON.stringify(payload)}\n\n`);
  }

  // Every event stream listener gets the payload of its own scope: a paired web
  // session only receives the threads and calls of its device.
  const broadcastState = (extra = {}) => {
    for (const [res, meta] of clients) {
      try {
        writeState(res, statePayload(extra, meta.deviceId));
      } catch {
        clients.delete(res);
      }
    }
  };

  function contactLookup(phone) {
    const digits = String(phone).replace(/[^\d]/g, '');
    const match = contacts.find((c) => {
      const other = String(c.phone).replace(/[^\d]/g, '');
      if (!digits || !other) return false;
      return other === digits || (digits.length >= 7 && other.slice(-10) === digits.slice(-10));
    });
    return match?.name || null;
  }

  function contactNameFor(phone) {
    return contactLookup(phone) || String(phone);
  }

  // Auth is required as soon as a master code is configured or any phone has
  // registered for pairing. Without both, the server runs open for local dev.
  function authRequired() {
    return Boolean(config.apiToken) || store.listDevices().some((device) => Boolean(device.secret));
  }

  // A requester is either the master code (sees everything), a paired web session
  // (sees only its own device) or, in open dev mode, anonymous.
  function authorize(req, url) {
    if (!authRequired()) return { ok: true, deviceId: null, master: true };
    const token = requestToken(req, url);
    if (token && config.apiToken && safeEqual(token, config.apiToken)) {
      return { ok: true, deviceId: null, master: true };
    }
    const session = token ? store.getSession(token) : null;
    if (session) {
      return { ok: true, deviceId: session.deviceId, master: false, session };
    }
    return { ok: false, deviceId: null, master: false };
  }

  // A 6-digit code is easy to guess by brute force, so failed attempts per client
  // are counted and blocked for a while once the limit is reached.
  const authFailures = new Map();

  function clientIp(req) {
    const forwarded = req.headers['x-forwarded-for'];
    if (typeof forwarded === 'string' && forwarded.trim()) {
      return forwarded.split(',')[0].trim();
    }
    return req.socket?.remoteAddress || 'unknown';
  }

  function isBlocked(ip) {
    const entry = authFailures.get(ip);
    if (!entry) return false;
    if (Date.now() > entry.resetAt) {
      authFailures.delete(ip);
      return false;
    }
    return entry.count >= config.authFailLimit;
  }

  function recordFailure(ip) {
    const now = Date.now();
    const entry = authFailures.get(ip);
    if (!entry || now > entry.resetAt) {
      authFailures.set(ip, { count: 1, resetAt: now + config.authFailWindowSec * 1000 });
    } else {
      entry.count += 1;
    }
    if (authFailures.size > 1000) {
      for (const [key, value] of authFailures) {
        if (now > value.resetAt) authFailures.delete(key);
      }
    }
  }

  function clearFailures(ip) {
    authFailures.delete(ip);
  }

  function blockedResponse(res) {
    res.writeHead(429, {
      'content-type': 'application/json; charset=utf-8',
      'retry-after': String(config.authFailWindowSec),
      'cache-control': 'no-store',
    });
    res.end(JSON.stringify({ ok: false, error: 'too many wrong codes, try again later' }));
  }

  async function pushInbound(thread, message) {
    if (!apns || !apns.configured) return;
    const devices = store.listDevices().filter((device) => (device.platform || 'ios') === 'ios');
    await Promise.all(
      devices.map(async (device) => {
        const notification = {
          title: thread.name,
          body: message.e2e ? 'New encrypted message' : message.text,
          data: { messageId: message.id, sender: thread.phone, text: message.text, threadId: thread.id },
        };
        let result = await apns.send(device.token, { ...notification, sandbox: Boolean(device.sandbox) });
        // A debug build registers a sandbox token while Release builds use production:
        // if APNs rejects the token, retry in the other environment and remember the one that works.
        if (
          !result.ok &&
          result.status === 400 &&
          ['BadDeviceToken', 'DeviceTokenNotForTopic'].includes(result.reason)
        ) {
          const retry = await apns.send(device.token, { ...notification, sandbox: !device.sandbox });
          if (retry.ok) {
            store.updateDevice(device.token, { sandbox: !device.sandbox });
            logger.log(`apns: ${device.platform} device switched to ${retry.sandbox ? 'sandbox' : 'production'}`);
            return;
          }
          result = retry;
        }
        if (!result.ok && !result.skipped) {
          logger.warn(`apns: push to ${device.platform} device failed: ${result.status || ''} ${result.reason || ''}`);
        }
      }),
    );
  }

  // A ringing call is pushed to the paired iPhone as a PushKit VoIP notification so
  // CallKit can show it on the lock screen; the end of the call closes it again.
  async function pushVoip(deviceId, event, entry) {
    if (!apns || typeof apns.sendVoip !== 'function' || !apns.configured) return;
    const ended = event === 'call:ended';
    const ringing = event === 'call:incoming' && entry.direction === 'incoming';
    if (!ended && !ringing) return;
    const tokens = store.listVoipTokens({ deviceId: deviceId || undefined });
    if (!tokens.length) return;
    const payload = {
      callId: entry.id,
      phone: entry.e2e ? '' : entry.phone,
      name: entry.e2e ? 'Incoming call' : entry.name || entry.phone,
      direction: entry.direction,
      event: ended ? 'ended' : 'incoming',
      sealed: Boolean(entry.e2e),
    };
    await Promise.all(
      tokens.map(async (item) => {
        let result = await apns.sendVoip(item.token, { ...payload, sandbox: Boolean(item.sandbox) });
        if (
          !result.ok &&
          result.status === 400 &&
          ['BadDeviceToken', 'DeviceTokenNotForTopic'].includes(result.reason)
        ) {
          const retry = await apns.sendVoip(item.token, { ...payload, sandbox: !item.sandbox });
          if (retry.ok) {
            store.updateVoipToken(item.token, { sandbox: !item.sandbox });
            logger.log(`apns: voip token switched to ${retry.sandbox ? 'sandbox' : 'production'}`);
            return;
          }
          result = retry;
        }
        if (!result.ok && !result.skipped) {
          logger.warn(`apns: voip push failed: ${result.status || ''} ${result.reason || ''}`);
        }
      }),
    );
  }

  // Each phone signs its requests with its own secret; older setups fall back to
  // the shared webhook secret (or no check at all in local development).
  function verifyDeviceRequest(req, raw, deviceId) {
    const device = deviceId ? store.getDevice(deviceId) : null;
    const secret = device?.secret || config.webhookSecret;
    if (!secret) return true;
    const headerSecret = req.headers['x-petros-secret'];
    const signed = verifyWebhookSignature({
      secret,
      rawBody: raw,
      timestamp: req.headers['x-timestamp'],
      signature: req.headers['x-signature'],
      maxAgeSec: config.webhookMaxAgeSec,
    });
    return signed || (Boolean(headerSecret) && safeEqual(headerSecret, secret));
  }

  async function handleInbound(req, res) {
    const ip = clientIp(req);
    if (isBlocked(ip)) return blockedResponse(res);
    const raw = await readBody(req);
    let body = {};
    try {
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return sendJson(res, 400, { ok: false, error: 'invalid JSON' });
    }
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const device = deviceId ? store.getDevice(deviceId) : null;
    if (!verifyDeviceRequest(req, raw, deviceId)) {
      recordFailure(ip);
      return sendJson(res, 401, { ok: false, error: 'invalid webhook signature' });
    }
    clearFailures(ip);
    const scopeDevice = device ? device.token : deviceId || undefined;

    const toMillis = (value) => {
      if (typeof value === 'number' && Number.isFinite(value)) return value;
      const numeric = Number(value);
      if (value !== undefined && value !== null && value !== '' && Number.isFinite(numeric)) return numeric;
      const parsed = Date.parse(String(value ?? ''));
      return Number.isNaN(parsed) ? Date.now() : parsed;
    };
    const isoOf = (ms) => new Date(ms).toISOString();
    const stableId = (parts) =>
      crypto.createHash('sha1').update(parts.join('|')).digest('hex').slice(0, 16);

    // The phone's address book: replaces the device's contacts with this upload.
    if (body.event === 'contacts:import') {
      const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
      const contacts = Array.isArray(payload.contacts) ? payload.contacts : [];
      if (!contacts.length) return sendJson(res, 400, { ok: false, error: 'no contacts to import' });
      const imported = store.importContacts(scopeDevice, contacts);
      broadcastState();
      logger.log(`import: contacts:import stored ${imported} for ${scopeDevice || 'unknown'}`);
      return sendJson(res, 200, { ok: true, imported });
    }

    // Result of the phone's call-audio self-test (tone played and recorded back).
    if (body.event === 'callaudio:report') {
      const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
      const result = ['pass', 'weak', 'one-way', 'fail'].includes(payload.result) ? payload.result : '';
      if (!result) return sendJson(res, 400, { ok: false, error: 'result must be pass, one-way, weak or fail' });
      const device = scopeDevice ? store.getDevice(scopeDevice) : null;
      const entry = store.recordAudioCheck({
        deviceId: scopeDevice,
        model: String(payload.model || device?.model || 'Android phone').trim().slice(0, 60),
        android: String(payload.android || '').trim().slice(0, 40),
        result,
        rms: payload.rms,
        at: new Date().toISOString(),
      });
      broadcastState();
      logger.log(`callaudio: ${entry.model} (${entry.android || 'unknown'}) -> ${entry.result}`);
      return sendJson(res, 200, { ok: true, result: entry.result });
    }

    // History uploaded once by the phone after pairing: existing SMS and call log.
    if (body.event === 'sms:import' || body.event === 'call:import') {
      const payload = body.payload && typeof body.payload === 'object' ? body.payload : {};
      let imported = 0;
      let skipped = 0;
      if (body.event === 'sms:import') {
        const messages = Array.isArray(payload.messages) ? payload.messages.slice(0, 500) : [];
        if (!messages.length) return sendJson(res, 400, { ok: false, error: 'no messages to import' });
        const ordered = [...messages].sort((a, b) => toMillis(a?.at) - toMillis(b?.at));
        store.batch(() => {
          for (const item of ordered) {
            const address = String(item?.sender ?? item?.address ?? '').trim();
            const text = String(item?.message ?? item?.body ?? '');
            if (!address || !text) {
              skipped += 1;
              continue;
            }
            const at = toMillis(item.at);
            const outbound = String(item.direction) === 'out';
            const e2e = item?.e2e === true;
            if (e2e && !isSealed(text)) {
              skipped += 1;
              continue;
            }
            const messageId = item.id
              ? `m-${String(item.id)}`
              : `m-${stableId([address, String(at), text, outbound ? 'out' : 'in'])}`;
            const thread =
              store.findThreadByPhone(address, scopeDevice) ||
              store.openThread({ name: contactNameFor(address), phone: address, deviceId: scopeDevice });
            if (thread.messages.some((m) => m.id === messageId)) {
              skipped += 1;
              continue;
            }
            store.appendMessage(
              thread.id,
              {
                id: messageId,
                sender: outbound ? 'me' : 'them',
                text,
                timestamp: timeLabel(at),
                ...(outbound ? { status: 'Delivered' } : {}),
                ...(e2e ? { e2e: true } : {}),
              },
              { unread: false },
            );
            imported += 1;
          }
        });
      } else {
        const calls = Array.isArray(payload.calls) ? payload.calls.slice(0, 500) : [];
        if (!calls.length) return sendJson(res, 400, { ok: false, error: 'no calls to import' });
        store.batch(() => {
          for (const item of calls) {
            const number = String(item?.number ?? item?.phone ?? '').trim();
            if (!number) {
              skipped += 1;
              continue;
            }
            const e2e = item?.e2e === true;
            if (e2e && !isSealed(number)) {
              skipped += 1;
              continue;
            }
            const at = toMillis(item.at ?? item.startedAt);
            const durationSec = Number.isFinite(Number(item.durationSec)) ? Number(item.durationSec) : 0;
            const direction = ['incoming', 'outgoing', 'missed'].includes(item.direction)
              ? item.direction
              : 'incoming';
            const callId = item.id ? `calllog-${String(item.id)}` : `callimp-${stableId([number, String(at)])}`;
            const already = store.getCall(callId) || (!e2e && store.listCalls({ deviceId: scopeDevice }).some((call) => {
              if (call.deviceId !== scopeDevice) return false;
              const sameNumber = String(call.phone).replace(/[^\d]/g, '') === number.replace(/[^\d]/g, '');
              if (!sameNumber) return false;
              const started = Date.parse(call.startedAt);
              return Number.isFinite(started) && Math.abs(started - at) < 90_000;
            }));
            if (already) {
              skipped += 1;
              continue;
            }
            store.recordCall({
              callId,
              deviceId: scopeDevice,
              phone: number,
              name: e2e ? number : item.name || contactLookup(number) || number,
              startedAt: isoOf(at),
              endedAt: isoOf(at + Math.max(0, durationSec) * 1000),
              answered: direction !== 'missed',
              durationSec,
              direction,
              e2e,
            });
            imported += 1;
          }
        });
      }
      if (imported) broadcastState();
      logger.log(`import: ${body.event} imported ${imported}, skipped ${skipped}`);
      return sendJson(res, 200, { ok: true, imported, skipped });
    }

    const inbound = normalizeInbound(body);
    if (!inbound) {
      const call = normalizeCallEvent(body);
      if (!call) return sendJson(res, 400, { ok: false, error: 'not an sms:received or call event' });
      const callDevice = scopeDevice ? store.getDevice(scopeDevice) : null;
      if (call.e2e && call.phone && !isSealed(call.phone)) {
        return sendJson(res, 400, { ok: false, error: 'malformed encrypted call event' });
      }
      if (!call.e2e && e2eStrictFor(callDevice)) {
        return sendJson(res, 400, { ok: false, error: 'encryption required' });
      }
      const entry = store.recordCall({
        callId: call.callId,
        deviceId: scopeDevice,
        phone: call.phone,
        name: call.e2e ? call.phone : call.contactName || contactLookup(call.phone) || call.phone,
        startedAt: call.startedAt,
        endedAt: call.endedAt,
        answered: call.answered,
        durationSec: call.durationSec,
        direction: call.direction,
        e2e: call.e2e,
        ended: String(body.event || '') === 'call:ended',
      });
      logger.log(`call: ${call.event} ${call.e2e ? '(sealed)' : call.phone} (${entry.id}) -> ${entry.direction}`);
      broadcastState({ inboundCall: { callId: entry.id, phone: entry.phone, direction: entry.direction } });
      pushVoip(scopeDevice, String(body.event || ''), entry).catch((err) => logger.warn('apns voip push error', err));
      return sendJson(res, 200, { ok: true, callId: entry.id, direction: entry.direction });
    }

    const inboundDevice = scopeDevice ? store.getDevice(scopeDevice) : null;
    if (inbound.e2e && !isSealed(inbound.text)) {
      return sendJson(res, 400, { ok: false, error: 'malformed encrypted payload' });
    }
    if (!inbound.e2e && e2eStrictFor(inboundDevice)) {
      return sendJson(res, 400, { ok: false, error: 'encryption required' });
    }
    const thread =
      store.findThreadByPhone(inbound.sender, scopeDevice) ||
      store.openThread({ name: contactNameFor(inbound.sender), phone: inbound.sender, deviceId: scopeDevice });
    const messageId = inbound.messageId ? `m-${inbound.messageId}` : undefined;
    // Retries from the phone resend the same messageId: keep the stored message once.
    const existingMessage = messageId && thread.messages.find((m) => m.id === messageId);
    if (existingMessage) {
      return sendJson(res, 200, { ok: true, threadId: thread.id, messageId, duplicate: true });
    }
    const appended = store.appendMessage(
      thread.id,
      {
        id: messageId,
        sender: 'them',
        text: inbound.text,
        timestamp: timeLabel(inbound.receivedAt),
        ...(inbound.e2e ? { e2e: true } : {}),
      },
      { unread: true },
    );
    logger.log(`inbox: ${inbound.sender} -> ${thread.name} (${appended.message.id})${inbound.e2e ? ' [sealed]' : ''}`);
    broadcastState({ inbound: { threadId: thread.id, name: thread.name, text: inbound.text, messageId: appended.message.id } });
    pushInbound(thread, appended.message).catch((err) => logger.warn('apns push error', err));
    return sendJson(res, 200, { ok: true, threadId: thread.id, messageId: appended.message.id });
  }

  // The Android phone that should run an outbound action: the paired session's own
  // phone when there is one, otherwise the most recently seen Android phone.
  function androidDeviceFor(deviceIdHint) {
    if (deviceIdHint) {
      const device = store.getDevice(deviceIdHint);
      if (device?.secret) return device;
    }
    const candidates = store
      .listDevices()
      .filter((device) => device.platform === 'android' && device.secret)
      .sort((a, b) => Date.parse(b.seenAt || 0) - Date.parse(a.seenAt || 0));
    return candidates[0] || null;
  }

  async function handleCommandsPoll(req, res) {
    const ip = clientIp(req);
    if (isBlocked(ip)) return blockedResponse(res);
    const raw = await readBody(req);
    let body = {};
    try {
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return sendJson(res, 400, { ok: false, error: 'invalid JSON' });
    }
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const device = deviceId ? store.getDevice(deviceId) : null;
    if (!device) return sendJson(res, 400, { ok: false, error: 'unknown device' });
    if (!verifyDeviceRequest(req, raw, deviceId)) {
      recordFailure(ip);
      return sendJson(res, 401, { ok: false, error: 'invalid webhook signature' });
    }
    clearFailures(ip);
    const commands = store.takePendingCommands(deviceId);
    if (commands.length) logger.log(`commands: delivered ${commands.length} to ${deviceId}`);
    // Hand the phone the web client's E2E public key so it can derive the session
    // key and seal its own events; the server marks the phone as ready for strict E2E.
    const peerKey = store.latestClientKey(deviceId);
    if (peerKey && (device.peerKey !== peerKey || !device.peerKeyDelivered)) {
      store.updateDevice(deviceId, { peerKey, peerKeyDelivered: true });
    }
    return sendJson(res, 200, { ok: true, commands, ...(peerKey ? { peerKey } : {}) });
  }

  async function handleCommandsAck(req, res) {
    const ip = clientIp(req);
    if (isBlocked(ip)) return blockedResponse(res);
    const raw = await readBody(req);
    let body = {};
    try {
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return sendJson(res, 400, { ok: false, error: 'invalid JSON' });
    }
    const deviceId = typeof body.deviceId === 'string' ? body.deviceId.trim() : '';
    const device = deviceId ? store.getDevice(deviceId) : null;
    if (!device) return sendJson(res, 400, { ok: false, error: 'unknown device' });
    if (!verifyDeviceRequest(req, raw, deviceId)) {
      recordFailure(ip);
      return sendJson(res, 401, { ok: false, error: 'invalid webhook signature' });
    }
    clearFailures(ip);
    const id = String(body.id ?? '').trim();
    const command = id ? store.getCommand(id) : null;
    if (!command || command.deviceId !== deviceId) {
      return sendJson(res, 404, { ok: false, error: 'unknown command' });
    }
    const ok = body.ok !== false;
    const error = typeof body.error === 'string' && body.error.trim() ? body.error.trim().slice(0, 200) : undefined;
    // A carrier delivery report for an SMS the phone already reported as sent.
    if (body.delivered === true && ok && command.kind === 'sms' && command.threadId && command.messageId) {
      const thread = store.getThread(command.threadId);
      const message = thread?.messages.find((m) => m.id === command.messageId);
      if (message && message.status !== 'Failed') {
        store.updateMessage(thread.id, command.messageId, { status: 'Delivered', error: undefined });
      }
      broadcastState();
      logger.log(`commands: sms ${command.id} delivered`);
      return sendJson(res, 200, { ok: true });
    }
    store.finishCommand(command.id, { status: ok ? 'done' : 'failed', ...(error ? { error } : {}) });
    let sendError = null;
    if (command.kind === 'sms' && command.threadId && command.messageId) {
      const thread = store.getThread(command.threadId);
      if (thread) {
        if (ok) {
          const routeStatus = thread.routeMode === 'server-routed' ? 'Server-Routed' : 'Delivered';
          store.updateMessage(thread.id, command.messageId, { status: routeStatus, error: undefined });
        } else {
          sendError = error || 'The phone could not send the SMS';
          store.updateMessage(thread.id, command.messageId, { status: 'Failed', error: sendError });
        }
      }
    } else if (!ok && command.kind === 'call') {
      logger.warn(`commands: call to ${command.phone} failed on ${deviceId}: ${error || 'unknown'}`);
    }
    broadcastState(sendError ? { sendError } : {});
    logger.log(`commands: ${command.kind} ${command.id} ${ok ? 'done' : 'failed'} on ${deviceId}`);
    return sendJson(res, 200, { ok: true });
  }

  async function handlePairRegister(req, res) {
    const ip = clientIp(req);
    if (isBlocked(ip)) return blockedResponse(res);
    const body = await readJson(req);
    const deviceId = String(body?.deviceId || '').trim();
    const secret = String(body?.secret || '').trim();
    if (!/^[A-Za-z0-9_-]{4,64}$/.test(deviceId) || !/^[A-Za-z0-9_-]{8,128}$/.test(secret)) {
      recordFailure(ip);
      return sendJson(res, 400, { ok: false, error: 'deviceId and secret are required' });
    }
    const name = typeof body?.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : undefined;
    const hardwareId = typeof body?.hardwareId === 'string' && body.hardwareId.trim()
      ? body.hardwareId.trim().slice(0, 80)
      : undefined;
    const cleanUrls = (value) =>
      Array.isArray(value)
        ? value
            .filter((url) => typeof url === 'string' && /^https?:\/\/[A-Za-z0-9.:-]{4,80}$/.test(url.trim()))
            .map((url) => url.trim().replace(/\/+$/, ''))
            .slice(0, 8)
        : undefined;
    const localUrls = cleanUrls(body?.localUrls);
    const bluetoothUrls = cleanUrls(body?.bluetoothUrls);
    const model = typeof body?.model === 'string' && body.model.trim() ? body.model.trim().slice(0, 60) : undefined;
    const e2eKey = isPublicKey(body?.e2eKey) ? body.e2eKey : undefined;
    const sims = Array.isArray(body?.sims)
      ? body.sims
          .filter((sim) => sim && (typeof sim.id === 'string' || typeof sim.id === 'number'))
          .map((sim) => ({
            id: String(sim.id).trim().slice(0, 32),
            slot: Number.isFinite(Number(sim.slot)) ? Number(sim.slot) : 0,
            name: String(sim.name ?? '').trim().slice(0, 60),
            number: String(sim.number ?? '').trim().slice(0, 40),
          }))
          .filter((sim) => sim.id)
          .slice(0, 4)
      : undefined;
    const before = store.listDevices().map((device) => ({ ...device }));
    store.registerDevice({
      token: deviceId,
      platform: 'android',
      secret,
      name,
      hardwareId,
      localUrls,
      bluetoothUrls,
      sims,
      model,
      e2eKey,
    });
    // The same physical phone signing in with a new token (a reinstall) takes over
    // its earlier threads, calls, sessions and queued commands. Older installs did
    // not send a hardwareId, so a same-named phone without one is matched too.
    if (hardwareId) {
      const stale = before.filter(
        (device) =>
          device.token !== deviceId &&
          (device.hardwareId === hardwareId ||
            (!device.hardwareId && device.platform === 'android' && name && device.name === name)),
      );
      if (stale.length) {
        const result = store.mergeDevices(stale.map((device) => device.token), deviceId);
        store.updateDevice(deviceId, { hardwareId, secret, name });
        logger.log(
          `pair: merged ${result.merged} older device(s) into ${deviceId} (${result.failedCommands} stale command(s) failed, ${result.duplicatesCollapsed} duplicate thread(s) collapsed)`,
        );
        broadcastState();
      }
    }
    clearFailures(ip);
    logger.log(`pair: device registered ${deviceId}`);
    const peerKey = store.latestClientKey(deviceId);
    return sendJson(res, 200, { ok: true, deviceId, ...(peerKey ? { peerKey } : {}) });
  }

  // The phone shows a 6-digit code that changes every minute; entering it here
  // pairs this web client with that phone and returns a session token.
  async function handlePair(req, res) {
    const ip = clientIp(req);
    if (isBlocked(ip)) return blockedResponse(res);
    const body = await readJson(req);
    const code = String(body?.code ?? '').trim();
    if (!/^\d{6}$/.test(code)) {
      recordFailure(ip);
      return sendJson(res, 400, { ok: false, error: 'send the 6-digit code shown on the phone' });
    }
    const publicKey = body?.publicKey === undefined ? undefined : String(body.publicKey ?? '').trim();
    if (publicKey !== undefined && publicKey !== '' && !isPublicKey(publicKey)) {
      return sendJson(res, 400, { ok: false, error: 'invalid encryption public key' });
    }
    const wantedId = typeof body?.deviceId === 'string' ? body.deviceId.trim() : '';
    const candidates = store.listDevices().filter((item) => item.secret && (!wantedId || item.token === wantedId));
    const device = candidates.find((item) => verifyPairCode(item.secret, code));
    if (!device) {
      recordFailure(ip);
      return sendJson(res, 401, { ok: false, error: 'code is wrong or expired' });
    }
    const session = store.createSession(device.token, device.name || 'Android phone', publicKey || undefined);
    clearFailures(ip);
    logger.log(`pair: ${device.token} paired with the web app${publicKey ? ' (E2E key exchanged)' : ''}`);
    return sendJson(res, 200, {
      ok: true,
      token: session.token,
      deviceId: device.token,
      name: session.name,
      phoneKey: device.e2eKey || null,
    });
  }

  async function handleSend(req, res, auth = { master: true, deviceId: null }) {
    const scope = auth.deviceId || null;
    const body = await readJson(req);
    if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid JSON' });
    const thread = store.getThread(body.threadId);
    if (!thread || (scope && !auth.master && thread.deviceId !== scope)) {
      return sendJson(res, 404, { ok: false, error: 'unknown thread' });
    }
    const text = String(body.text ?? '').trim();
    if (!text && !body.attachment) return sendJson(res, 400, { ok: false, error: 'empty message' });
    // A conversation remembers its SIM so every text from it uses the chosen line.
    const requestedSim = typeof body.sim === 'string' ? body.sim.trim().slice(0, 32) : '';
    if (requestedSim) store.setThreadSim(thread.id, requestedSim);
    const sim = requestedSim || thread.sim || '';
    // End-to-end encryption: once the paired phone and web client exchanged keys,
    // message bodies must arrive sealed and are stored and relayed as opaque text.
    const device = androidDeviceFor(thread.deviceId || scope);
    const e2eRequired = Boolean(text && e2eActiveFor(device));
    const e2e = body.e2e === true;
    if (e2e && text && !isSealed(text)) {
      return sendJson(res, 400, { ok: false, error: 'malformed encrypted message' });
    }
    if (e2eRequired && !(e2e && isSealed(text))) {
      return sendJson(res, 400, { ok: false, error: 'encrypted message required' });
    }

    const routeStatus = thread.routeMode === 'server-routed' ? 'Server-Routed' : 'Delivered';
    const appended = store.appendMessage(thread.id, {
      sender: 'me',
      text,
      timestamp: timeLabel(),
      status: 'Sending',
      attachment: body.attachment,
      ...(e2e && text ? { e2e: true } : {}),
    });
    const messageId = appended.message.id;
    let sendError = null;
    let routedToPhone = false;

    if (config.gateway.configured && text && !e2e) {
      try {
        const result = await sendSms(config.gateway, { phone: thread.phone, text });
        store.updateMessage(thread.id, messageId, { status: routeStatus });
        logger.log(`send: gateway accepted ${result.id || '(no id)'} for ${thread.phone}`);
      } catch (err) {
        sendError = err.message;
        store.updateMessage(thread.id, messageId, { status: 'Failed', error: sendError });
        logger.error(`send: gateway failed: ${sendError}`);
      }
    } else if (text) {
      // No HTTP gateway: the paired Android phone with the SIM sends the SMS itself.
      if (device) {
        store.enqueueCommand({
          deviceId: device.token,
          kind: 'sms',
          phone: thread.phone,
          text,
          threadId: thread.id,
          messageId,
          ...(sim ? { sim } : {}),
          ...(e2e ? { e2e: true } : {}),
        });
        routedToPhone = true;
        logger.log(`send: queued SMS to ${thread.phone} on ${device.token}${e2e ? ' [sealed]' : ''}`);
      } else {
        store.updateMessage(thread.id, messageId, { status: routeStatus });
      }
    } else {
      store.updateMessage(thread.id, messageId, { status: routeStatus });
    }

    broadcastState(sendError ? { sendError } : {});

    if (demo && !routedToPhone && !e2e) {
      setTimeout(() => {
        const reply = store.appendMessage(thread.id, {
          sender: 'them',
          text: 'Got it — sounds good! Talk shortly.',
          timestamp: timeLabel(),
        });
        if (reply) broadcastState({ inbound: { threadId: thread.id, name: thread.name, text: reply.message.text, messageId: reply.message.id } });
      }, 1800).unref?.();
    }

    return sendJson(res, 200, statePayload(sendError ? { sendError } : {}, scope));
  }

  function serveStatic(req, res, pathname) {
    const dist = path.resolve(config.distDir);
    let target = path.resolve(dist, '.' + decodeURIComponent(pathname));
    if (!target.startsWith(dist)) {
      res.writeHead(403);
      return res.end('Forbidden');
    }
    let stat = fs.existsSync(target) ? fs.statSync(target) : null;
    if (stat?.isDirectory()) {
      target = path.join(target, 'index.html');
      stat = fs.existsSync(target) ? fs.statSync(target) : null;
    }
    if (!stat) {
      if (path.extname(pathname)) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('Not found');
      }
      target = path.join(dist, 'index.html');
      stat = fs.existsSync(target) ? fs.statSync(target) : null;
      if (!stat) {
        res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
        return res.end('Build output missing: run npm run build');
      }
    }
    const ext = path.extname(target).toLowerCase();
    const hashed = /-[A-Za-z0-9_]{8,}\./.test(path.basename(target));
    res.writeHead(200, {
      'content-type': MIME[ext] || 'application/octet-stream',
      'content-length': stat.size,
      'cache-control': hashed ? 'public, max-age=31536000, immutable' : 'no-cache',
    });
    if (req.method === 'HEAD') return res.end();
    fs.createReadStream(target).pipe(res);
  }

  const server = http.createServer(async (req, res) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let pathname = url.pathname;

      if (config.basePath) {
        if (pathname === config.basePath) {
          res.writeHead(308, { location: `${config.basePath}/${url.search}` });
          return res.end();
        }
        if (!pathname.startsWith(config.basePath + '/')) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          return res.end('Not found');
        }
        pathname = pathname.slice(config.basePath.length);
      }

      if (pathname.startsWith('/api/')) {
        if (req.method === 'GET' && pathname === '/api/health') {
          const apkFile = path.resolve(config.apkPath);
          const apkExists = fs.existsSync(apkFile);
          const ipaFile = path.resolve(config.ipaPath);
          const ipaExists = fs.existsSync(ipaFile);
          return sendJson(res, 200, {
            status: 'ok',
            service: 'petros-call',
            uptime_s: Math.round((Date.now() - startedAt) / 1000),
            gateway: { configured: config.gateway.configured, mode: config.gateway.configured ? 'android-sms-gateway' : 'demo' },
            apns: { configured: Boolean(apns?.configured) },
            apk: { available: apkExists, bytes: apkExists ? fs.statSync(apkFile).size : 0 },
            ipa: { available: ipaExists, bytes: ipaExists ? fs.statSync(ipaFile).size : 0 },
          });
        }
        if (pathname === '/api/apk' && (req.method === 'GET' || req.method === 'HEAD')) {
          const apkFile = path.resolve(config.apkPath);
          if (!fs.existsSync(apkFile)) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            return res.end('APK not published yet');
          }
          const stat = fs.statSync(apkFile);
          res.writeHead(200, {
            'content-type': 'application/vnd.android.package-archive',
            'content-length': stat.size,
            'content-disposition': 'attachment; filename="petros-call.apk"',
            'cache-control': 'no-cache',
          });
          if (req.method === 'HEAD') return res.end();
          return fs.createReadStream(apkFile).pipe(res);
        }
        if (pathname === '/api/ipa' && (req.method === 'GET' || req.method === 'HEAD')) {
          const ipaFile = path.resolve(config.ipaPath);
          if (!fs.existsSync(ipaFile)) {
            res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
            return res.end('IPA not published yet');
          }
          const stat = fs.statSync(ipaFile);
          res.writeHead(200, {
            'content-type': 'application/octet-stream',
            'content-length': stat.size,
            'content-disposition': 'attachment; filename="petros-call.ipa"',
            'cache-control': 'no-cache',
          });
          if (req.method === 'HEAD') return res.end();
          return fs.createReadStream(ipaFile).pipe(res);
        }
        if (req.method === 'POST' && pathname === '/api/inbox') return await handleInbound(req, res);
        if (req.method === 'POST' && pathname === '/api/commands/poll') return await handleCommandsPoll(req, res);
        if (req.method === 'POST' && pathname === '/api/commands/ack') return await handleCommandsAck(req, res);
        if (req.method === 'POST' && pathname === '/api/pair/register') return await handlePairRegister(req, res);
        if (req.method === 'POST' && pathname === '/api/pair') return await handlePair(req, res);

        const ip = clientIp(req);
        if (isBlocked(ip)) return blockedResponse(res);
        const auth = authorize(req, url);
        if (!auth.ok) {
          if (authRequired()) recordFailure(ip);
          return sendJson(res, 401, { ok: false, error: 'unauthorized' });
        }
        clearFailures(ip);

        const scope = auth.deviceId || null;
        const ownsThread = (thread) =>
          Boolean(thread) && (auth.master || !auth.deviceId || thread.deviceId === auth.deviceId);

        if (req.method === 'GET' && pathname === '/api/state') {
          return sendJson(res, 200, statePayload({ time: timeLabel(), serverTime: new Date().toISOString() }, scope));
        }
        if (req.method === 'POST' && pathname === '/api/pair/logout') {
          if (auth.session) store.deleteSession(auth.session.token);
          broadcastState();
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'POST' && pathname === '/api/e2e/key') {
          const body = await readJson(req);
          const publicKey = typeof body?.publicKey === 'string' ? body.publicKey.trim() : '';
          if (!isPublicKey(publicKey)) return sendJson(res, 400, { ok: false, error: 'invalid public key' });
          if (!auth.session) return sendJson(res, 400, { ok: false, error: 'a paired session is required' });
          store.updateSessionKey(auth.session.token, publicKey);
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'POST' && pathname === '/api/voip/register') {
          const body = await readJson(req);
          const token = typeof body?.token === 'string' ? body.token.trim() : '';
          if (!/^[A-Fa-f0-9]{32,400}$/.test(token)) {
            return sendJson(res, 400, { ok: false, error: 'a hex PushKit token is required' });
          }
          store.registerVoipToken({
            token: token.toLowerCase(),
            deviceId: auth.deviceId || null,
            sandbox: body?.sandbox === true,
            name: typeof body?.name === 'string' && body.name.trim() ? body.name.trim().slice(0, 60) : undefined,
          });
          logger.log(`voip: registered PushKit token for ${auth.deviceId || 'any phone'}`);
          return sendJson(res, 200, { ok: true });
        }
        if (req.method === 'GET' && pathname === '/api/events') {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          writeState(res, statePayload({}, scope));
          clients.set(res, { deviceId: scope });
          const heartbeat = setInterval(() => {
            try { res.write(': ping\n\n'); } catch { /* ignore */ }
          }, 25000);
          req.on('close', () => {
            clearInterval(heartbeat);
            clients.delete(res);
          });
          return undefined;
        }
        if (req.method === 'POST' && pathname === '/api/send') return await handleSend(req, res, auth);
        if (req.method === 'POST' && pathname === '/api/call') {
          const body = await readJson(req);
          const phone = String(body?.phone ?? '').trim();
          if (!phone) return sendJson(res, 400, { ok: false, error: 'phone is required' });
          const callE2e = body?.e2e === true;
          if (callE2e && !isSealed(phone)) {
            return sendJson(res, 400, { ok: false, error: 'malformed encrypted call command' });
          }
          const device = androidDeviceFor(scope);
          if (!device) return sendJson(res, 200, { ok: true, queued: false });
          if (!callE2e && e2eActiveFor(device)) {
            return sendJson(res, 400, { ok: false, error: 'encrypted call required' });
          }
          const requestedSim = typeof body?.sim === 'string' ? body.sim.trim().slice(0, 32) : '';
          const thread = callE2e ? null : store.findThreadByPhone(phone, scope);
          const sim = requestedSim || thread?.sim || '';
          const callId = `call-web-${crypto.randomUUID().slice(0, 8)}`;
          const command = store.enqueueCommand({
            deviceId: device.token,
            kind: 'call',
            phone,
            callId,
            ...(sim ? { sim } : {}),
            ...(callE2e ? { e2e: true } : {}),
          });
          logger.log(`call: queued ${callE2e ? '(sealed)' : phone} on ${device.token} (${command.id})`);
          return sendJson(res, 200, { ok: true, queued: true, commandId: command.id, callId });
        }
        if (req.method === 'POST' && pathname === '/api/call/action') {
          const body = await readJson(req);
          const action = String(body?.action ?? '').trim();
          if (action !== 'answer' && action !== 'end') {
            return sendJson(res, 400, { ok: false, error: 'action must be answer or end' });
          }
          const device = androidDeviceFor(scope);
          if (!device) return sendJson(res, 200, { ok: true, queued: false });
          const command = store.enqueueCommand({
            deviceId: device.token,
            kind: `call-${action}`,
            phone: String(body?.phone ?? '').trim(),
          });
          logger.log(`call: ${action} queued on ${device.token} (${command.id})`);
          return sendJson(res, 200, { ok: true, queued: true, commandId: command.id });
        }
        // Wireless debugging pairing from the second phone's web app: the phone pairs
        // itself while Android's "Pair device with pairing code" popup stays open.
        if (req.method === 'POST' && pathname === '/api/adb/pair') {
          const body = await readJson(req);
          const code = String(body?.code ?? '').trim();
          if (code && !/^\d{6}$/.test(code)) {
            return sendJson(res, 400, { ok: false, error: 'Enter the 6-digit pairing code' });
          }
          const port = Number(body?.port ?? 0);
          if (!Number.isInteger(port) || port < 0 || port > 65535) {
            return sendJson(res, 400, { ok: false, error: 'Enter the port shown in the pairing popup' });
          }
          if (!code && !port) {
            return sendJson(res, 400, {
              ok: false,
              error: 'Enter the 6-digit code and port from the pairing popup',
            });
          }
          const host = typeof body?.host === 'string' ? body.host.trim().slice(0, 64) : '';
          const device = androidDeviceFor(scope);
          if (!device) return sendJson(res, 400, { ok: false, error: 'No Android phone is registered yet' });
          const command = store.enqueueCommand({
            deviceId: device.token,
            kind: 'adb-pair',
            phone: '',
            ...(code ? { code } : {}),
            port,
            ...(host ? { host } : {}),
          });
          logger.log(`adb: pair queued on ${device.token} (${command.id})${code ? '' : ' [connect port]'}`);
          return sendJson(res, 200, { ok: true, queued: true, commandId: command.id });
        }
        const commandStatusMatch = pathname.match(/^\/api\/commands\/([^/]+)$/);
        if (req.method === 'GET' && commandStatusMatch) {
          const id = decodeURIComponent(commandStatusMatch[1]);
          const command = store.getCommand(id);
          if (!command || (scope && !auth.master && command.deviceId !== scope)) {
            return sendJson(res, 404, { ok: false, error: 'unknown command' });
          }
          return sendJson(res, 200, {
            ok: true,
            command: {
              id: command.id,
              kind: command.kind,
              status: command.status,
              ...(command.error ? { error: command.error } : {}),
            },
          });
        }
        if (req.method === 'POST' && pathname === '/api/threads') {
          const body = await readJson(req);
          if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid JSON' });
          const thread = store.openThread({
            id: body.id,
            name: body.name,
            phone: body.phone,
            contactId: body.contactId,
            deviceId: auth.deviceId || undefined,
          });
          broadcastState();
          return sendJson(res, 200, statePayload({ threadId: thread.id }, scope));
        }
        const threadMatch = pathname.match(/^\/api\/threads\/([^/]+)(?:\/(read|pin|sim))?$/);
        if (threadMatch) {
          const id = decodeURIComponent(threadMatch[1]);
          const action = threadMatch[2];
          const thread = store.getThread(id);
          if (!ownsThread(thread)) return sendJson(res, 404, { ok: false, error: 'unknown thread' });
          if (req.method === 'POST' && action === 'sim') {
            const body = await readJson(req);
            const sim = typeof body?.sim === 'string' ? body.sim.trim().slice(0, 32) : '';
            store.setThreadSim(id, sim);
            broadcastState();
            return sendJson(res, 200, statePayload({}, scope));
          }
          if (req.method === 'POST' && action === 'read') {
            store.markRead(id);
            broadcastState();
            return sendJson(res, 200, statePayload({}, scope));
          }
          if (req.method === 'POST' && action === 'pin') {
            if (!store.togglePin(id)) return sendJson(res, 404, { ok: false, error: 'unknown thread' });
            broadcastState();
            return sendJson(res, 200, statePayload({}, scope));
          }
          if (req.method === 'DELETE' && !action) {
            const removed = store.deleteThread(id);
            if (!removed) return sendJson(res, 404, { ok: false, error: 'unknown thread' });
            broadcastState();
            return sendJson(res, 200, statePayload({}, scope));
          }
        }
        const callMatch = pathname.match(/^\/api\/calls\/([^/]+)$/);
        if (req.method === 'DELETE' && callMatch) {
          const callId = decodeURIComponent(callMatch[1]);
          const visible = store.listCalls({ deviceId: scope }).some((call) => call.id === callId);
          if (!visible) return sendJson(res, 404, { ok: false, error: 'unknown call' });
          store.deleteCall(callId);
          broadcastState();
          return sendJson(res, 200, statePayload({}, scope));
        }
        if (req.method === 'POST' && pathname === '/api/devices') {
          const body = await readJson(req);
          if (!body?.token) return sendJson(res, 400, { ok: false, error: 'token is required' });
          const devices = store.registerDevice({
            token: String(body.token),
            platform: body.platform,
            sandbox: typeof body.sandbox === 'boolean' ? body.sandbox : undefined,
          });
          return sendJson(res, 200, { ok: true, devices: devices.length });
        }
        return sendJson(res, 404, { ok: false, error: 'unknown endpoint' });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        return res.end();
      }
      // The Windows installer is a .cmd file, which the static publisher refuses
      // to carry, so the server hands it out itself with the download name.
      if (pathname === '/install-windows.cmd') {
        const installer = path.resolve(config.installersDir || '', 'install-windows.txt');
        if (!fs.existsSync(installer)) {
          res.writeHead(404, { 'content-type': 'text/plain; charset=utf-8' });
          return res.end('installer not found');
        }
        const stat = fs.statSync(installer);
        res.writeHead(200, {
          'content-type': 'text/plain; charset=utf-8',
          'content-length': stat.size,
          'content-disposition': 'attachment; filename="install-windows.cmd"',
          'cache-control': 'no-cache',
        });
        if (req.method === 'HEAD') return res.end();
        return fs.createReadStream(installer).pipe(res);
      }
      return serveStatic(req, res, pathname === '/' ? '/index.html' : pathname);
    } catch (err) {
      logger.error('request failed', err);
      if (!res.headersSent) sendJson(res, 500, { ok: false, error: 'internal error' });
      else res.end();
      return undefined;
    }
  });

  server.store = store;
  server.broadcastState = broadcastState;
  const audioRooms = createAudioRooms(logger);
  server.audioRooms = audioRooms;
  server.on('upgrade', (req, socket, head) => {
    try {
      const url = new URL(req.url, 'http://localhost');
      let pathname = url.pathname;
      if (config.basePath) {
        if (!pathname.startsWith(config.basePath + '/')) {
          socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
          return socket.destroy();
        }
        pathname = pathname.slice(config.basePath.length);
      }
      if (pathname === '/api/audio') {
        handleAudioUpgrade(req, socket, head, { store, config, url, logger, rooms: audioRooms });
        return undefined;
      }
      socket.write('HTTP/1.1 404 Not Found\r\nConnection: close\r\n\r\n');
      return socket.destroy();
    } catch (err) {
      logger.error('websocket upgrade failed', err);
      return socket.destroy();
    }
  });
  return server;
}
