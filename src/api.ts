import type { MessageAttachment, MessageThread } from './types';

export interface ServerSnapshot {
  ok: boolean;
  demo: boolean;
  gateway: { configured: boolean; mode: string };
  threads: MessageThread[];
  inbound?: { threadId: string; name: string; text: string; messageId: string };
  error?: string;
}

export interface ThreadDraft {
  id?: string;
  name: string;
  phone: string;
  contactId?: string;
}

async function call<T>(path: string, init?: RequestInit): Promise<T> {
  const res = await fetch(`api/${path}`, {
    ...init,
    headers: init?.body ? { 'content-type': 'application/json' } : undefined,
  });
  if (!res.ok) {
    throw new Error(`Petros Call API ${path} failed with ${res.status}`);
  }
  return (await res.json()) as T;
}

export const api = {
  state: () => call<ServerSnapshot>('state'),
  send: (threadId: string, text: string, attachment?: MessageAttachment) =>
    call<ServerSnapshot>('send', {
      method: 'POST',
      body: JSON.stringify({ threadId, text, attachment }),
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
