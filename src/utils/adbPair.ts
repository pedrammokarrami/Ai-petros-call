export interface AdbPairInput {
  code: string;
  port: number;
  host: string;
}

/**
 * Parses what the user types from Android's "Pair device with pairing code" popup
 * into the code and port (and the IP when it is pasted with the port). It also
 * accepts just the "IP address & Port" line at the top of Wireless debugging, so
 * the same box connects the helper after a successful pair.
 */
export function parseAdbPairInput(raw: string): AdbPairInput | null {
  const text = raw.trim();
  if (!text) return null;
  let code = '';
  let port = 0;
  let host = '';
  const hostPort = text.match(/(\d{1,3}(?:\.\d{1,3}){3})\s*:\s*(\d{2,5})/);
  if (hostPort) {
    host = hostPort[1];
    port = Number(hostPort[2]) || 0;
  }
  const tokens = text.split(/[\s,;:/|]+/).filter(Boolean);
  for (const token of tokens) {
    const digits = token.replace(/\D/g, '');
    if (digits.length === 6 && !code) {
      code = digits;
    } else if (digits.length >= 2 && digits.length <= 5 && !port) {
      port = Number(digits) || 0;
    }
  }
  if (!code && !hostPort) {
    const all = text.replace(/\D/g, '');
    if (all.length === 6) {
      code = all;
    } else if (all.length >= 7 && all.length <= 12) {
      code = all.slice(0, 6);
      if (!port) port = Number(all.slice(6)) || 0;
    }
  }
  if (code && !/^\d{6}$/.test(code)) code = '';
  const validPort = port >= 1 && port <= 65535 ? port : 0;
  if (!code && !validPort) return null;
  return { code, port: validPort, host };
}
