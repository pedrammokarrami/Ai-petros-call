// Bridge to the SMS Gateway for Android (capcom6/android-sms-gateway).
// Sending:   POST {base}/3rdparty/v1/messages   {textMessage:{text}, phoneNumbers:[...]}
//            (Basic auth or Bearer JWT) — see smsgateway.Message in client-go.
// Receiving: the app posts a webhook with event "sms:received", signed with
//            X-Signature = hex(HMAC-SHA256(signingKey, rawBody + X-Timestamp)).
import crypto from 'node:crypto';

export function apiBase(url) {
  const trimmed = String(url || '').trim().replace(/\/+$/, '');
  if (!trimmed) return '';
  return /\/3rdparty\/v1$/.test(trimmed) ? trimmed : `${trimmed}/3rdparty/v1`;
}

export function gatewayFromEnv(env = process.env) {
  const url = (env.SMS_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  return {
    url,
    apiBase: apiBase(url),
    user: env.SMS_GATEWAY_USER || '',
    pass: env.SMS_GATEWAY_PASS || '',
    token: env.SMS_GATEWAY_TOKEN || '',
    sim: env.SMS_GATEWAY_SIM ? Number(env.SMS_GATEWAY_SIM) : undefined,
    configured: Boolean(url),
  };
}

export async function sendSms(gateway, { phone, text }) {
  if (!gateway.configured) {
    throw new Error('SMS gateway is not configured');
  }
  const headers = { 'content-type': 'application/json' };
  if (gateway.token) {
    headers.authorization = `Bearer ${gateway.token}`;
  } else if (gateway.user) {
    headers.authorization =
      'Basic ' + Buffer.from(`${gateway.user}:${gateway.pass}`).toString('base64');
  }
  const body = {
    textMessage: { text },
    phoneNumbers: [phone],
    withDeliveryReport: true,
  };
  if (Number.isFinite(gateway.sim)) body.simNumber = gateway.sim;

  const res = await fetch(`${gateway.apiBase || apiBase(gateway.url)}/messages`, {
    method: 'POST',
    headers,
    body: JSON.stringify(body),
    signal: AbortSignal.timeout(15000),
  });
  const raw = await res.text();
  let json = null;
  try {
    json = raw ? JSON.parse(raw) : null;
  } catch {
    json = null;
  }
  if (!res.ok) {
    const reason = json?.message || json?.error || raw.slice(0, 200) || `HTTP ${res.status}`;
    throw new Error(`SMS gateway rejected the message: ${res.status} ${reason}`);
  }
  return { id: json?.id || null, state: json?.state || 'Pending', status: res.status };
}

// Official scheme (client-go smsgateway.VerifyWebhookSignature):
// X-Signature = hex(HMAC-SHA256(signingKey, rawBody + X-Timestamp)).
export function verifyWebhookSignature({
  secret,
  rawBody,
  timestamp,
  signature,
  maxAgeSec = 300,
  nowMs = Date.now(),
}) {
  if (!secret || !timestamp || !signature) return false;
  if (!/^\d+$/.test(String(timestamp))) return false;
  const ts = Number(timestamp);
  if (Number.isFinite(maxAgeSec) && maxAgeSec > 0) {
    const ageSec = Math.abs(nowMs / 1000 - ts);
    if (ageSec > maxAgeSec) return false;
  }
  const candidate = String(signature).replace(/^sha256=/i, '').trim().toLowerCase();
  const expected = crypto
    .createHmac('sha256', secret)
    .update(rawBody)
    .update(String(timestamp))
    .digest('hex');
  const a = Buffer.from(candidate);
  const b = Buffer.from(expected);
  return a.length === b.length && crypto.timingSafeEqual(a, b);
}

// Accepts the call events posted by the Petros Call Android app:
// {event:"call:incoming"|"call:ended", payload:{callId, number, startedAt, endedAt, answered, durationSec}}
export function normalizeCallEvent(body) {
  if (!body || typeof body !== 'object') return null;
  const event = String(body.event || '');
  if (!event.startsWith('call:')) return null;
  const p = body.payload && typeof body.payload === 'object' ? body.payload : body;
  const callId = String(p.callId ?? p.id ?? '').trim() || undefined;
  const phone = String(p.number ?? p.phone ?? p.sender ?? p.from ?? '').trim();
  // A call:ended event may come without the number (call log access revoked):
  // the call id is enough to close the record opened by call:incoming.
  if (!phone && !callId) return null;
  const duration = p.durationSec ?? p.duration;
  const direction = ['incoming', 'outgoing'].includes(String(p.direction))
    ? String(p.direction)
    : undefined;
  return {
    event,
    callId,
    phone,
    direction,
    startedAt: p.startedAt ?? p.started_at ?? p.timestamp ?? new Date().toISOString(),
    endedAt: p.endedAt ?? p.ended_at ?? undefined,
    answered: typeof p.answered === 'boolean' ? p.answered : undefined,
    durationSec: Number.isFinite(Number(duration)) ? Number(duration) : undefined,
    contactName:
      typeof p.contactName === 'string' && p.contactName.trim() ? p.contactName.trim() : undefined,
    e2e: p.e2e === true,
  };
}

// Accepts the official webhook envelope
// {event:"sms:received", payload:{messageId,sender,message,receivedAt,...}}
// and the flat shape used by SmsForwarder-style forwarders.
export function normalizeInbound(body) {
  if (!body || typeof body !== 'object') return null;
  if (body.event && body.event !== 'sms:received') return null;
  const p = body.payload && typeof body.payload === 'object' ? body.payload : body;
  const sender = String(p.sender ?? p.from ?? p.phone ?? p.address ?? '').trim();
  const text = String(p.message ?? p.text ?? p.body ?? p.content ?? '').trim();
  if (!sender || !text) return null;
  return {
    messageId: String(p.messageId ?? p.id ?? '').trim() || undefined,
    sender,
    recipient: String(p.recipient ?? p.to ?? '').trim() || undefined,
    text,
    receivedAt: p.receivedAt ?? p.date ?? p.timestamp ?? new Date().toISOString(),
    simNumber: p.simNumber,
    e2e: p.e2e === true,
  };
}
