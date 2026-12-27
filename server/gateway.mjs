// Bridge to the SMS Gateway for Android (capcom6/android-sms-gateway).
// Sending: POST {base}/3rdparty/v1/message   (Basic auth or Bearer JWT)
// Receiving: the Android app posts a webhook with event "sms:received".

export function gatewayFromEnv(env = process.env) {
  const url = (env.SMS_GATEWAY_URL || '').trim().replace(/\/+$/, '');
  return {
    url,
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
    text,
    phoneNumbers: [phone],
    withDeliveryReport: true,
  };
  if (Number.isFinite(gateway.sim)) body.simNumber = gateway.sim;

  const res = await fetch(`${gateway.url}/3rdparty/v1/message`, {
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
    const reason = json?.message || raw.slice(0, 200) || `HTTP ${res.status}`;
    throw new Error(`SMS gateway rejected the message: ${res.status} ${reason}`);
  }
  return { id: json?.id || json?.messageId || null, status: res.status };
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
  };
}
