// Petros Call HTTP server: serves the Relay web app and the SMS bridge API.
// Built on node:http only, so the container needs no native modules.
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { apnsFromEnv, createApns } from './apns.mjs';
import { gatewayFromEnv, normalizeInbound, sendSms } from './gateway.mjs';
import { createStore } from './store.mjs';

const MIME = {
  '.html': 'text/html; charset=utf-8',
  '.js': 'text/javascript; charset=utf-8',
  '.mjs': 'text/javascript; charset=utf-8',
  '.css': 'text/css; charset=utf-8',
  '.json': 'application/json; charset=utf-8',
  '.svg': 'image/svg+xml',
  '.png': 'image/png',
  '.jpg': 'image/jpeg',
  '.jpeg': 'image/jpeg',
  '.webp': 'image/webp',
  '.ico': 'image/x-icon',
  '.woff2': 'font/woff2',
  '.map': 'application/json; charset=utf-8',
};

function normalizeBase(raw) {
  const value = String(raw ?? '').trim();
  if (!value || value === '/') return '';
  return '/' + value.replace(/^\/+|\/+$/g, '');
}

export function createConfig(env = process.env) {
  return {
    port: Number(env.PORT || 8080),
    host: env.HOST || '0.0.0.0',
    basePath: normalizeBase(env.BASE_PATH),
    dataDir: env.DATA_DIR || path.resolve(process.cwd(), 'data'),
    distDir: env.DIST_DIR || fileURLToPath(new URL('../dist/', import.meta.url)),
    tz: env.TZ_NAME || 'Asia/Tehran',
    gateway: gatewayFromEnv(env),
    apns: apnsFromEnv(env),
    webhookSecret: env.WEBHOOK_SECRET || '',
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

function validWebhookSignature(rawBody, secret, header) {
  if (!header) return false;
  const candidate = String(header).replace(/^sha256=/, '').trim();
  const mac = crypto.createHmac('sha256', secret).update(rawBody).digest();
  return candidate === mac.toString('hex') || candidate === mac.toString('base64');
}

export function createApp({ config, seed, contacts = [], logger = console, apnsSender } = {}) {
  const store = createStore({ dataDir: config.dataDir, seed, logger });
  const apns = apnsSender || createApns(config.apns);
  const clients = new Set();
  const startedAt = Date.now();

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

  const statePayload = (extra = {}) => ({
    ok: true,
    demo,
    gateway: { configured: config.gateway.configured, mode: config.gateway.configured ? 'android-sms-gateway' : 'demo' },
    threads: store.listThreads(),
    ...extra,
  });

  function broadcast(event, payload) {
    const chunk = `event: ${event}\ndata: ${JSON.stringify(payload)}\n\n`;
    for (const res of clients) {
      try {
        res.write(chunk);
      } catch {
        clients.delete(res);
      }
    }
  }

  const broadcastState = (extra = {}) => broadcast('state', statePayload(extra));

  function contactNameFor(phone) {
    const digits = String(phone).replace(/[^\d]/g, '');
    const match = contacts.find((c) => {
      const other = String(c.phone).replace(/[^\d]/g, '');
      if (!digits || !other) return false;
      return other === digits || (digits.length >= 7 && other.slice(-10) === digits.slice(-10));
    });
    return match?.name || String(phone);
  }

  async function pushInbound(thread, message) {
    if (!apns || !apns.configured) return;
    const devices = store.listDevices();
    await Promise.all(
      devices.map(async (device) => {
        const result = await apns.send(device.token, {
          title: thread.name,
          body: message.text,
          data: { messageId: message.id, sender: thread.phone, text: message.text, threadId: thread.id },
          sandbox: device.sandbox,
        });
        if (!result.ok && !result.skipped) {
          logger.warn(`apns: push to ${device.platform} device failed: ${result.status || ''} ${result.reason || ''}`);
        }
      }),
    );
  }

  async function handleInbound(req, res) {
    const raw = await readBody(req);
    if (config.webhookSecret) {
      const headerSecret = req.headers['x-petros-secret'];
      const signature = req.headers['x-signature'];
      const ok = headerSecret === config.webhookSecret || validWebhookSignature(raw, config.webhookSecret, signature);
      if (!ok) return sendJson(res, 401, { ok: false, error: 'invalid webhook secret' });
    }
    let body = {};
    try {
      body = raw.trim() ? JSON.parse(raw) : {};
    } catch {
      return sendJson(res, 400, { ok: false, error: 'invalid JSON' });
    }
    const inbound = normalizeInbound(body);
    if (!inbound) return sendJson(res, 400, { ok: false, error: 'not an sms:received event' });

    const thread =
      store.findThreadByPhone(inbound.sender) ||
      store.openThread({ name: contactNameFor(inbound.sender), phone: inbound.sender });
    const appended = store.appendMessage(
      thread.id,
      {
        id: inbound.messageId ? `m-${inbound.messageId}` : undefined,
        sender: 'them',
        text: inbound.text,
        timestamp: timeLabel(inbound.receivedAt),
      },
      { unread: true },
    );
    logger.log(`inbox: ${inbound.sender} -> ${thread.name} (${appended.message.id})`);
    broadcastState({ inbound: { threadId: thread.id, name: thread.name, text: inbound.text, messageId: appended.message.id } });
    pushInbound(thread, appended.message).catch((err) => logger.warn('apns push error', err));
    return sendJson(res, 200, { ok: true, threadId: thread.id, messageId: appended.message.id });
  }

  async function handleSend(req, res) {
    const body = await readJson(req);
    if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid JSON' });
    const thread = store.getThread(body.threadId);
    if (!thread) return sendJson(res, 404, { ok: false, error: 'unknown thread' });
    const text = String(body.text ?? '').trim();
    if (!text && !body.attachment) return sendJson(res, 400, { ok: false, error: 'empty message' });

    const routeStatus = thread.routeMode === 'server-routed' ? 'Server-Routed' : 'Delivered';
    const appended = store.appendMessage(thread.id, {
      sender: 'me',
      text,
      timestamp: timeLabel(),
      status: 'Sending',
      attachment: body.attachment,
    });
    const messageId = appended.message.id;

    if (config.gateway.configured && text) {
      try {
        const result = await sendSms(config.gateway, { phone: thread.phone, text });
        store.updateMessage(thread.id, messageId, { status: routeStatus });
        logger.log(`send: gateway accepted ${result.id || '(no id)'} for ${thread.phone}`);
      } catch (err) {
        logger.error(`send: gateway failed: ${err.message}`);
      }
    } else {
      store.updateMessage(thread.id, messageId, { status: routeStatus });
    }

    broadcastState();

    if (demo) {
      setTimeout(() => {
        const reply = store.appendMessage(thread.id, {
          sender: 'them',
          text: 'Got it — sounds good! Talk shortly.',
          timestamp: timeLabel(),
        });
        if (reply) broadcastState({ inbound: { threadId: thread.id, name: thread.name, text: reply.message.text, messageId: reply.message.id } });
      }, 1800).unref?.();
    }

    return sendJson(res, 200, statePayload());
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
          return sendJson(res, 200, {
            status: 'ok',
            service: 'petros-call',
            uptime_s: Math.round((Date.now() - startedAt) / 1000),
            gateway: statePayload().gateway,
            apns: { configured: Boolean(apns?.configured) },
            threads: store.listThreads().length,
            devices: store.listDevices().length,
          });
        }
        if (req.method === 'GET' && pathname === '/api/state') {
          return sendJson(res, 200, statePayload({ time: timeLabel(), serverTime: new Date().toISOString() }));
        }
        if (req.method === 'GET' && pathname === '/api/events') {
          res.writeHead(200, {
            'content-type': 'text/event-stream; charset=utf-8',
            'cache-control': 'no-cache, no-transform',
            connection: 'keep-alive',
            'x-accel-buffering': 'no',
          });
          res.write(`event: state\ndata: ${JSON.stringify(statePayload())}\n\n`);
          clients.add(res);
          const heartbeat = setInterval(() => {
            try { res.write(': ping\n\n'); } catch { /* ignore */ }
          }, 25000);
          req.on('close', () => {
            clearInterval(heartbeat);
            clients.delete(res);
          });
          return undefined;
        }
        if (req.method === 'POST' && pathname === '/api/inbox') return await handleInbound(req, res);
        if (req.method === 'POST' && pathname === '/api/send') return await handleSend(req, res);
        if (req.method === 'POST' && pathname === '/api/threads') {
          const body = await readJson(req);
          if (!body || typeof body !== 'object') return sendJson(res, 400, { ok: false, error: 'invalid JSON' });
          const thread = store.openThread({
            id: body.id,
            name: body.name,
            phone: body.phone,
            contactId: body.contactId,
          });
          broadcastState();
          return sendJson(res, 200, statePayload({ threadId: thread.id }));
        }
        const threadMatch = pathname.match(/^\/api\/threads\/([^/]+)(?:\/(read|pin))?$/);
        if (threadMatch) {
          const id = decodeURIComponent(threadMatch[1]);
          const action = threadMatch[2];
          if (req.method === 'POST' && action === 'read') {
            store.markRead(id);
            broadcastState();
            return sendJson(res, 200, statePayload());
          }
          if (req.method === 'POST' && action === 'pin') {
            if (!store.togglePin(id)) return sendJson(res, 404, { ok: false, error: 'unknown thread' });
            broadcastState();
            return sendJson(res, 200, statePayload());
          }
          if (req.method === 'DELETE' && !action) {
            const removed = store.deleteThread(id);
            if (!removed) return sendJson(res, 404, { ok: false, error: 'unknown thread' });
            broadcastState();
            return sendJson(res, 200, statePayload());
          }
        }
        if (req.method === 'POST' && pathname === '/api/devices') {
          const body = await readJson(req);
          if (!body?.token) return sendJson(res, 400, { ok: false, error: 'token is required' });
          const devices = store.registerDevice({
            token: String(body.token),
            platform: body.platform,
            sandbox: body.sandbox,
          });
          return sendJson(res, 200, { ok: true, devices: devices.length });
        }
        return sendJson(res, 404, { ok: false, error: 'unknown endpoint' });
      }

      if (req.method !== 'GET' && req.method !== 'HEAD') {
        res.writeHead(405);
        return res.end();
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
  return server;
}
