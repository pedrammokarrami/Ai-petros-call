// End-to-end encryption for the web client: an ECDH P-256 key pair per browser,
// exchanged with the paired Android phone (through the pairing QR code or the
// server), AES-256-GCM over message bodies, call numbers and live audio frames.
// The relay only ever stores and forwards the sealed strings and bytes.

const SAMPLE_TEXT = new TextEncoder();
const decoder = new TextDecoder();

const IDENTITY_KEY = 'petros.e2e.identity';
const PEER_KEY = 'petros.e2e.peer';

export interface E2eIdentity {
  publicKey: string;
  privateJwk: JsonWebKey;
}

export interface PairQrPayload {
  deviceId: string;
  code: string;
  key: string;
  name?: string;
}

function subtle(): SubtleCrypto {
  return globalThis.crypto.subtle;
}

export function bytesToB64url(bytes: Uint8Array): string {
  let binary = '';
  for (let i = 0; i < bytes.length; i += 1) binary += String.fromCharCode(bytes[i]);
  return btoa(binary).replace(/\+/g, '-').replace(/\//g, '_').replace(/=+$/, '');
}

export function b64urlToBytes(value: string): Uint8Array {
  const padded = value.replace(/-/g, '+').replace(/_/g, '/');
  const withPad = padded + '='.repeat((4 - (padded.length % 4)) % 4);
  const binary = atob(withPad);
  const out = new Uint8Array(binary.length);
  for (let i = 0; i < binary.length; i += 1) out[i] = binary.charCodeAt(i);
  return out;
}

export function isSealed(value: unknown): value is string {
  return typeof value === 'string' && /^e1\.[A-Za-z0-9_-]{8,64}\.[A-Za-z0-9_-]{8,8192}$/.test(value);
}

export function isSealedFrame(bytes: Uint8Array): boolean {
  return bytes.length > 1 && bytes[0] === 0xe1;
}

export async function generateIdentity(): Promise<E2eIdentity> {
  const pair = await subtle().generateKey({ name: 'ECDH', namedCurve: 'P-256' }, true, [
    'deriveBits',
  ]);
  const raw = await subtle().exportKey('raw', pair.publicKey);
  const privateJwk = await subtle().exportKey('jwk', pair.privateKey);
  return { publicKey: bytesToB64url(new Uint8Array(raw)), privateJwk };
}

/** Loads this browser's identity from localStorage or creates a new one. */
export async function ensureIdentity(): Promise<E2eIdentity> {
  try {
    const stored = window.localStorage.getItem(IDENTITY_KEY);
    if (stored) {
      const parsed = JSON.parse(stored) as E2eIdentity;
      if (parsed?.publicKey && parsed?.privateJwk) return parsed;
    }
  } catch {
    /* storage unavailable: keep an in-memory identity for this page */
  }
  const created = await generateIdentity();
  try {
    window.localStorage.setItem(IDENTITY_KEY, JSON.stringify(created));
  } catch {
    /* ignore */
  }
  return created;
}

export function storedPeerKey(): string {
  try {
    return window.localStorage.getItem(PEER_KEY) || '';
  } catch {
    return '';
  }
}

export function storePeerKey(peerKey: string) {
  try {
    if (peerKey) window.localStorage.setItem(PEER_KEY, peerKey);
    else window.localStorage.removeItem(PEER_KEY);
  } catch {
    /* ignore */
  }
}

/** ECDH shared secret hashed with SHA-256 into an AES-256-GCM key. */
export async function deriveKey(identity: E2eIdentity, peerPublic: string): Promise<CryptoKey> {
  const privateKey = await subtle().importKey(
    'jwk',
    identity.privateJwk,
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    ['deriveBits'],
  );
  const publicKey = await subtle().importKey(
    'raw',
    b64urlToBytes(peerPublic),
    { name: 'ECDH', namedCurve: 'P-256' },
    false,
    [],
  );
  const secret = await subtle().deriveBits({ name: 'ECDH', public: publicKey }, privateKey, 256);
  const digest = await subtle().digest('SHA-256', secret);
  return subtle().importKey('raw', digest, { name: 'AES-GCM' }, false, ['encrypt', 'decrypt']);
}

/** Short readable fingerprint of both public keys; the phone shows the same text. */
export async function fingerprint(a: string, b: string): Promise<string> {
  const ordered = [a, b].sort().join(':');
  const digest = await subtle().digest('SHA-256', SAMPLE_TEXT.encode(ordered));
  const hex = Array.from(new Uint8Array(digest).slice(0, 8))
    .map((value) => value.toString(16).padStart(2, '0'))
    .join('')
    .toUpperCase();
  return hex.match(/.{4}/g)?.join(' ') || hex;
}

export async function sealText(key: CryptoKey, plain: string): Promise<string> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv }, key, SAMPLE_TEXT.encode(plain)),
  );
  return `e1.${bytesToB64url(iv)}.${bytesToB64url(ciphertext)}`;
}

export async function openText(key: CryptoKey, sealed: string): Promise<string | null> {
  try {
    const parts = sealed.split('.');
    if (parts.length !== 3 || parts[0] !== 'e1') return null;
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: b64urlToBytes(parts[1]) },
      key,
      b64urlToBytes(parts[2]),
    );
    return decoder.decode(plain);
  } catch {
    return null;
  }
}

/** Seals one PCM audio frame as 0xE1 || 12-byte IV || AES-GCM ciphertext+tag. */
export async function sealFrame(key: CryptoKey, frame: Uint8Array): Promise<Uint8Array> {
  const iv = crypto.getRandomValues(new Uint8Array(12));
  const ciphertext = new Uint8Array(
    await subtle().encrypt({ name: 'AES-GCM', iv }, key, frame),
  );
  const out = new Uint8Array(1 + 12 + ciphertext.length);
  out[0] = 0xe1;
  out.set(iv, 1);
  out.set(ciphertext, 13);
  return out;
}

export async function openFrame(key: CryptoKey, frame: Uint8Array): Promise<Uint8Array | null> {
  if (!isSealedFrame(frame) || frame.length < 30) return null;
  try {
    const plain = await subtle().decrypt(
      { name: 'AES-GCM', iv: frame.slice(1, 13) },
      key,
      frame.slice(13),
    );
    return new Uint8Array(plain);
  } catch {
    return null;
  }
}

/** Parses the JSON encoded in the QR code shown by the Android phone. */
export function parsePairQr(text: string): PairQrPayload | null {
  try {
    const parsed = JSON.parse(text) as Record<string, unknown>;
    if (parsed.t !== 'petros-pair') return null;
    const code = String(parsed.code ?? '').trim();
    const key = String(parsed.key ?? '').trim();
    if (!/^\d{6}$/.test(code) || !/^[A-Za-z0-9_-]{80,130}$/.test(key)) return null;
    return {
      deviceId: String(parsed.deviceId ?? '').trim(),
      code,
      key,
      name: typeof parsed.name === 'string' ? parsed.name : undefined,
    };
  } catch {
    return null;
  }
}
