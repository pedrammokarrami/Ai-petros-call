// Minimal APNs provider (token-based auth, HTTP/2) using only Node built-ins.
// Sources: APNs provider API documentation (ES256 JWT + /3/device/<token>).
import crypto from 'node:crypto';
import http2 from 'node:http2';

export function apnsFromEnv(env = process.env) {
  const key = (env.APNS_KEY_P8 || '').replace(/\\n/g, '\n').trim();
  const keyId = (env.APNS_KEY_ID || '').trim();
  const teamId = (env.APNS_TEAM_ID || '').trim();
  const bundleId = (env.APNS_BUNDLE_ID || '').trim();
  let privateKey = null;
  if (key) {
    try {
      privateKey = crypto.createPrivateKey(key);
    } catch {
      privateKey = null;
    }
  }
  return {
    key, keyId, teamId, bundleId, privateKey,
    sandbox: (env.APNS_ENV || '').toLowerCase() === 'sandbox',
    configured: Boolean(privateKey && keyId && teamId && bundleId),
  };
}

function base64url(input) {
  return Buffer.from(input).toString('base64url');
}

// APNs wants the ES256 signature as raw R||S, Node produces DER.
export function derToRawJose(der) {
  let offset = 2;
  if (der[1] & 0x80) offset = 2 + (der[1] & 0x7f);
  if (der[offset] !== 0x02) throw new Error('unexpected DER signature');
  const rLen = der[offset + 1];
  let r = der.subarray(offset + 2, offset + 2 + rLen);
  let pos = offset + 2 + rLen;
  if (der[pos] !== 0x02) throw new Error('unexpected DER signature');
  const sLen = der[pos + 1];
  let s = der.subarray(pos + 2, pos + 2 + sLen);
  while (r.length > 32 && r[0] === 0x00) r = r.subarray(1);
  while (s.length > 32 && s[0] === 0x00) s = s.subarray(1);
  const raw = Buffer.alloc(64);
  raw.set(r, 32 - r.length);
  raw.set(s, 64 - s.length);
  return raw;
}

const TOKEN_TTL_MS = 50 * 60 * 1000;

export function createApns(config, { http2Module = http2 } = {}) {
  let cached = null;

  function authToken(nowMs = Date.now()) {
    if (cached && nowMs - cached.issuedAt < TOKEN_TTL_MS) return cached.token;
    const header = base64url(JSON.stringify({ alg: 'ES256', kid: config.keyId }));
    const claims = base64url(
      JSON.stringify({ iss: config.teamId, iat: Math.floor(nowMs / 1000) }),
    );
    const signingInput = `${header}.${claims}`;
    const signature = crypto
      .createSign('SHA256')
      .update(signingInput)
      .sign(config.privateKey);
    const token = `${signingInput}.${base64url(derToRawJose(signature))}`;
    cached = { token, issuedAt: nowMs };
    return token;
  }

  function send(deviceToken, { title, body, data = {}, sandbox = config.sandbox, category = 'REPLY' }) {
    const payload = JSON.stringify({
      aps: {
        alert: { title, body },
        sound: 'default',
        ...(category ? { category } : {}),
      },
      ...data,
    });
    return push(deviceToken, {
      payload,
      topic: config.bundleId,
      pushType: 'alert',
      priority: '10',
      sandbox,
    });
  }

  // PushKit VoIP notification: wakes the iOS app to show the CallKit call screen on
  // the lock screen even when the Relay web view is not in front.
  function sendVoip(
    deviceToken,
    { callId, phone, name, direction = 'incoming', event = 'incoming', sandbox = config.sandbox },
  ) {
    const payload = JSON.stringify({
      aps: { 'content-available': 1 },
      type: event === 'ended' ? 'end-call' : 'incoming-call',
      callId: callId || '',
      phone: phone || '',
      name: name || phone || '',
      direction,
    });
    return push(deviceToken, {
      payload,
      topic: `${config.bundleId}.voip`,
      pushType: 'voip',
      priority: '10',
      sandbox,
      expiration: '0',
    });
  }

  function push(deviceToken, { payload, topic, pushType, priority, sandbox, expiration }) {
    if (!config.configured) return Promise.resolve({ ok: false, skipped: true, reason: 'apns not configured' });
    const host = sandbox ? 'api.sandbox.push.apple.com' : 'api.push.apple.com';
    return new Promise((resolve) => {
      const client = http2Module.connect(`https://${host}`);
      let settled = false;
      const finish = (result) => {
        if (settled) return;
        settled = true;
        try { client.close(); } catch { /* ignore */ }
        resolve({ sandbox: Boolean(sandbox), host, ...result });
      };
      client.on('error', (err) => finish({ ok: false, reason: err.message }));
      const req = client.request({
        ':method': 'POST',
        ':path': `/3/device/${deviceToken}`,
        authorization: `bearer ${authToken()}`,
        'apns-topic': topic,
        'apns-push-type': pushType,
        'apns-priority': priority,
        ...(expiration !== undefined ? { 'apns-expiration': expiration } : {}),
        'content-type': 'application/json',
      });
      let status = 0;
      let raw = '';
      req.on('response', (headers) => { status = Number(headers[':status']) || 0; });
      req.setEncoding('utf8');
      req.on('data', (chunk) => { raw += chunk; });
      req.on('end', () => {
        if (status === 200) return finish({ ok: true, status });
        let reason = raw;
        try { reason = JSON.parse(raw).reason || raw; } catch { /* keep raw */ }
        finish({ ok: false, status, reason });
      });
      req.on('error', (err) => finish({ ok: false, reason: err.message }));
      req.end(payload);
    });
  }

  return { configured: config.configured, send, sendVoip, authToken };
}
