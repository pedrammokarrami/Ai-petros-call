// Pairing codes: the Android app shows a 6-digit code that changes every minute.
// code = first 6 digits of HMAC-SHA256(deviceSecret, "petros-pair:" + minuteCounter).
// The same derivation runs in the Android app (Pairing.kt).
import crypto from 'node:crypto';

export const PAIR_STEP_MS = 60_000;

export function pairCounter(nowMs = Date.now()) {
  return Math.floor(nowMs / PAIR_STEP_MS);
}

export function pairCodeForCounter(secret, counter) {
  const digest = crypto
    .createHmac('sha256', String(secret || ''))
    .update(`petros-pair:${counter}`)
    .digest();
  const value = digest.readUInt32BE(0) % 1_000_000;
  return String(value).padStart(6, '0');
}

export function pairCode(secret, nowMs = Date.now()) {
  return pairCodeForCounter(secret, pairCounter(nowMs));
}

/** Accepts the current minute and one step either side for small clock differences. */
export function verifyPairCode(secret, code, nowMs = Date.now(), steps = 1) {
  if (!secret || !/^\d{6}$/.test(String(code || '').trim())) return false;
  const candidate = String(code).trim();
  const counter = pairCounter(nowMs);
  for (let offset = -steps; offset <= steps; offset += 1) {
    const expected = pairCodeForCounter(secret, counter + offset);
    const left = Buffer.from(expected);
    const right = Buffer.from(candidate);
    if (left.length === right.length && crypto.timingSafeEqual(left, right)) return true;
  }
  return false;
}

export function secondsUntilNextCode(nowMs = Date.now()) {
  return Math.ceil((PAIR_STEP_MS - (nowMs % PAIR_STEP_MS)) / 1000);
}
