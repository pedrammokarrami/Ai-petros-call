import type { MessageAttachment, MessageThread, ServerCallRecord } from './types';

export interface DeviceSim {
  id: string;
  slot?: number;
  name?: string;
  number?: string;
}

export interface AudioCheck {
  id: string;
  model: string;
  android: string;
  result: string;
  rms: number;
  at: string;
}

export interface ServerSnapshot {
  ok: boolean;
  demo: boolean;
  auth?: { required: boolean };
  gateway: { configured: boolean; mode: string };
  threads: MessageThread[];
  calls?: ServerCallRecord[];
  contacts?: { id: string; name: string; phone: string }[];
  audioChecks?: AudioCheck[];
  paired?: boolean;
  device?: {
    id: string;
    name: string;
    platform: string;
    model?: string | null;
    localUrls?: string[];
    bluetoothUrls?: string[];
    sims?: DeviceSim[];
    e2eKey?: string | null;
  } | null;
  activeCall?: {
    callId: string;
    phone: string;
    direction: string;
    answered: boolean;
    ringing: boolean;
  } | null;
  inbound?: { threadId: string; name: string; text: string; messageId: string };
  inboundCall?: { callId: string; phone: string; direction: string };
  sendError?: string | null;
  error?: string;
}

export interface PairResult {
  ok: boolean;
  token: string;
  deviceId: string;
  name: string;
  phoneKey?: string | null;
}

export interface CommandStatus {
  id: string;
  kind?: string;
  status: string;
  error?: string;
}

export interface ThreadDraft {
  id?: string;
  name: string;
  phone: string;
  contactId?: string;
}

export class ApiError extends Error {
  status: number;
  constructor(status: number, message: string) {
    super(message);
    this.status = status;
  }
}

const TOKEN_KEY = 'petros.token';

function cookiePath(): string {
  const path = window.location.pathname.replace(/[^/]*$/, '');
  return path || '/';
}

export function getToken(): string {
  try {
    return window.localStorage.getItem(TOKEN_KEY) || '';
  } catch {
    return '';
  }
}

export function setToken(token: string) {
  const value = token.trim();
  try {
    if (value) window.localStorage.setItem(TOKEN_KEY, value);
    else window.localStorage.removeItem(TOKEN_KEY);
  } catch {
    /* storage may be unavailable in private mode */
  }
  const secure = window.location.protocol === 'https:' ? '; Secure' : '';
  // The cookie lets EventSource (which cannot set headers) authenticate too.
  document.cookie = value
    ? `petros_token=${encodeURIComponent(value)}; path=${cookiePath()}; SameSite=Strict${secure}`
    : `petros_token=; path=${cookiePath()}; max-age=0; SameSite=Strict${secure}`;
}

// Accepts ?token=<session token> once, stores it and removes it from the URL so
// links can unlock the app without leaving the session token in the address bar.
export function consumeUrlToken() {
  try {
    const url = new URL(window.location.href);
    const code = url.searchParams.get('token') || url.searchParams.get('code');
    if (!code) return;
    setToken(code);
    url.searchParams.delete('code');
    url.searchParams.delete('token');
    window.history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
  } catch {
    /* ignore */
  }
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const token = getToken();
  const headers: Record<string, string> = {};
  if (init?.body) headers['content-type'] = 'application/json';
  if (token) headers.authorization = `Bearer ${token}`;
  const res = await fetch(`api/${path}`, { ...init, headers });
  if (!res.ok) {
    let message = `Petros Call API ${path} failed with ${res.status}`;
    try {
      const body = (await res.json()) as { error?: unknown };
      if (typeof body?.error === 'string' && body.error.trim()) message = body.error.trim();
    } catch {
      /* keep the generic message */
    }
    throw new ApiError(res.status, message);
  }
  return (await res.json()) as T;
}

export const api = {
  state: () => call<ServerSnapshot>('state'),
  pair: (code: string, options?: { deviceId?: string; publicKey?: string }) =>
    call<PairResult>('pair', {
      method: 'POST',
      body: JSON.stringify({ code, deviceId: options?.deviceId, publicKey: options?.publicKey }),
    }),
  registerE2eKey: (publicKey: string) =>
    call<{ ok: boolean }>('e2e/key', {
      method: 'POST',
      body: JSON.stringify({ publicKey }),
    }),
  logout: () => call<{ ok: boolean }>('pair/logout', { method: 'POST', body: '{}' }),
  dial: (phone: string, name?: string, sim?: string, e2e?: boolean) =>
    call<{ ok: boolean; queued?: boolean; commandId?: string }>('call', {
      method: 'POST',
      body: JSON.stringify({ phone, name, sim, ...(e2e ? { e2e: true } : {}) }),
    }),
  callAction: (action: 'answer' | 'end', phone?: string) =>
    call<{ ok: boolean; queued?: boolean }>('call/action', {
      method: 'POST',
      body: JSON.stringify({ action, phone }),
    }),
  adbPair: (code: string, port: number, host?: string) =>
    call<{
      ok: boolean;
      queued?: boolean;
      commandId?: string;
      command?: CommandStatus;
    }>('adb/pair', {
      method: 'POST',
      body: JSON.stringify({ code, port, ...(host ? { host } : {}) }),
    }),
  commandStatus: (id: string) =>
    call<{ ok: boolean; command?: CommandStatus }>(`commands/${encodeURIComponent(id)}`),
  send: (threadId: string, text: string, attachment?: MessageAttachment, sim?: string, e2e?: boolean) =>
    call<ServerSnapshot>('send', {
      method: 'POST',
      body: JSON.stringify({ threadId, text, attachment, sim, ...(e2e ? { e2e: true } : {}) }),
    }),
  setThreadSim: (threadId: string, sim: string) =>
    call<ServerSnapshot>(`threads/${encodeURIComponent(threadId)}/sim`, {
      method: 'POST',
      body: JSON.stringify({ sim }),
    }),
  openThread: (draft: ThreadDraft) =>
    call<ServerSnapshot>('threads', { method: 'POST', body: JSON.stringify(draft) }),
  markRead: (threadId: string) =>
    call<ServerSnapshot>(`threads/${encodeURIComponent(threadId)}/read`, {
      method: 'POST',
      body: '{}',
    }),
  togglePin: (threadId: string) =>
    call<ServerSnapshot>(`threads/${encodeURIComponent(threadId)}/pin`, {
      method: 'POST',
      body: '{}',
    }),
  deleteThread: (threadId: string) =>
    call<ServerSnapshot>(`threads/${encodeURIComponent(threadId)}`, { method: 'DELETE' }),
  registerDevice: (token: string, platform = 'web') =>
    call<{ ok: boolean; devices: number }>('devices', {
      method: 'POST',
      body: JSON.stringify({ token, platform }),
    }),
  subscribe(
    onSnapshot: (snapshot: ServerSnapshot) => void,
    onStatus?: (online: boolean) => void,
  ): () => void {
    const source = new EventSource('api/events');
    source.addEventListener('state', (event) => {
      try {
        onSnapshot(JSON.parse((event as MessageEvent).data) as ServerSnapshot);
      } catch {
        /* ignore malformed events */
      }
    });
    source.onopen = () => onStatus?.(true);
    source.onerror = () => onStatus?.(false);
    return () => source.close();
  },
};
