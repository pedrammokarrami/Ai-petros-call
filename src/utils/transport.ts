// Transport selection for the web app: the cloud server (Web), the Android
// phone's local server on the same WiFi, and the same server over the phone's
// Bluetooth tethering network. Pure helpers so the order, pinning and the
// query parameters that carry the cloud address across origins can be tested.

export type TransportKind = 'web' | 'wifi' | 'bluetooth';

export interface TransportCandidate {
  kind: TransportKind;
  /** Base URL without a trailing slash, e.g. https://aipetros.xyz/petros-call */
  url: string;
}

/** The order the app tries when a transport stops answering. */
export const TRANSPORT_ORDER: TransportKind[] = ['web', 'wifi', 'bluetooth'];

export function normalizeBase(raw: string | null | undefined): string {
  const value = String(raw ?? '').trim().replace(/\/+$/, '');
  if (!/^https?:\/\/[^\s/]+(\/[^\s]*)?$/i.test(value)) return '';
  return value;
}

/** The base URL of the page that is currently loaded (origin + directory). */
export function baseUrlOf(location: { origin: string; pathname: string }): string {
  const directory = String(location.pathname || '/').replace(/[^/]*$/, '');
  return normalizeBase(`${location.origin}${directory}`);
}

/** Android's Bluetooth tethering network uses 192.168.44.0/24 (bnep0). */
export function isBluetoothAddress(url: string): boolean {
  const match = /^https?:\/\/(\d{1,3}(?:\.\d{1,3}){3})(?::\d+)?/i.exec(normalizeBase(url));
  if (!match) return false;
  const octets = match[1].split('.').map((part) => Number(part));
  return octets[0] === 192 && octets[1] === 168 && octets[2] === 44;
}

export function kindOfUrl(url: string): TransportKind {
  const normalized = normalizeBase(url);
  if (!normalized) return 'web';
  if (/^https:\/\//i.test(normalized) && !/^https?:\/\/(\d{1,3}\.){3}\d{1,3}(?::\d+)?/i.test(normalized)) {
    return 'web';
  }
  return isBluetoothAddress(normalized) ? 'bluetooth' : 'wifi';
}

/**
 * Every transport this browser knows about, in the order Web, WiFi, Bluetooth.
 * The page that is loaded right now is always included so the chip can show it
 * even when the cloud address is not known yet.
 */
export function buildCandidates(input: {
  cloudUrl?: string;
  localUrls?: string[];
  bluetoothUrls?: string[];
  currentUrl?: string;
}): TransportCandidate[] {
  const out: TransportCandidate[] = [];
  const seen = new Set<string>();
  const add = (kind: TransportKind, raw: string) => {
    const url = normalizeBase(raw);
    if (!url || seen.has(url)) return;
    seen.add(url);
    out.push({ kind, url });
  };

  add('web', input.cloudUrl || '');
  for (const url of input.localUrls || []) {
    if (isBluetoothAddress(url)) add('bluetooth', url);
    else add('wifi', url);
  }
  for (const url of input.bluetoothUrls || []) add('bluetooth', url);

  const current = normalizeBase(input.currentUrl || '');
  if (current && !seen.has(current)) {
    seen.add(current);
    out.push({ kind: kindOfUrl(current), url: current });
  }
  return out;
}

export function currentKind(candidates: TransportCandidate[], currentUrl: string): TransportKind {
  const current = normalizeBase(currentUrl);
  const match = candidates.find((candidate) => candidate.url === current);
  return match ? match.kind : kindOfUrl(current);
}

/**
 * The next transport to try when the current one stops answering: the pinned
 * one when the visitor pinned a different transport, otherwise the next kind
 * in the order Web -> WiFi -> Bluetooth -> Web that exists.
 */
export function nextTransport(
  candidates: TransportCandidate[],
  currentUrl: string,
  pinned: TransportKind | null = null,
): TransportCandidate | null {
  if (!candidates.length) return null;
  const current = normalizeBase(currentUrl);
  const now = currentKind(candidates, current);

  if (pinned) {
    const pinnedCandidate = candidates.find((candidate) => candidate.kind === pinned);
    if (!pinnedCandidate) return null;
    return pinnedCandidate.url === current ? null : pinnedCandidate;
  }

  const start = TRANSPORT_ORDER.indexOf(now);
  for (let step = 1; step <= TRANSPORT_ORDER.length; step += 1) {
    const kind = TRANSPORT_ORDER[(start + step) % TRANSPORT_ORDER.length];
    if (kind === now) continue;
    const candidate = candidates.find((item) => item.kind === kind && item.url !== current);
    if (candidate) return candidate;
  }
  return null;
}

/**
 * URL to navigate to when switching transports. The local page learns the
 * cloud address (and any pin) through the query string, because browser
 * storage is per origin.
 */
export function switchUrl(
  candidate: TransportCandidate,
  cloudUrl: string,
  pin: TransportKind | null = null,
): string {
  const base = `${candidate.url}/`;
  const params = new URLSearchParams();
  if (candidate.kind !== 'web') {
    const cloud = normalizeBase(cloudUrl);
    if (cloud) params.set('cloud', cloud);
  }
  if (pin) params.set('pin', pin);
  const query = params.toString();
  return query ? `${base}?${query}` : base;
}

export function readSwitchParams(search: string): { cloudUrl: string; pin: TransportKind | null } {
  const params = new URLSearchParams(search || '');
  const cloudUrl = normalizeBase(params.get('cloud') || '');
  const pinRaw = params.get('pin');
  const pin: TransportKind | null =
    pinRaw === 'web' || pinRaw === 'wifi' || pinRaw === 'bluetooth' ? pinRaw : null;
  return { cloudUrl, pin };
}

export function transportLabel(kind: TransportKind): string {
  if (kind === 'web') return 'Web';
  if (kind === 'wifi') return 'WiFi';
  return 'Bluetooth';
}
