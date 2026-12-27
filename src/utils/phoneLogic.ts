import type { CallLogItem, Contact, MessageThread } from '../types';

export function normalizeDigits(raw: string): string {
  return raw.replace(/[^\d]/g, '');
}

export function formatPhoneNumber(raw: string): string {
  if (!raw) return '';
  // Preserve DTMF codes containing * or # without mangling
  if (/[*#]/.test(raw)) {
    return raw.slice(0, 20);
  }

  const hasPlus = raw.trim().startsWith('+');
  const digits = normalizeDigits(raw);
  if (!digits) return hasPlus ? '+' : '';

  if (hasPlus && digits.startsWith('1') && digits.length > 1) {
    const rest = digits.slice(1, 11);
    if (rest.length <= 3) return `+1 (${rest}`;
    if (rest.length <= 6) return `+1 (${rest.slice(0, 3)}) ${rest.slice(3)}`;
    return `+1 (${rest.slice(0, 3)}) ${rest.slice(3, 6)}-${rest.slice(6, 10)}`;
  }

  if (hasPlus) {
    return `+${digits.slice(0, 15)}`;
  }

  if (digits.length === 11 && digits.startsWith('1')) {
    const rest = digits.slice(1);
    return `+1 (${rest.slice(0, 3)}) ${rest.slice(3, 6)}-${rest.slice(6)}`;
  }

  if (digits.length <= 3) return digits;
  if (digits.length <= 7) {
    return `${digits.slice(0, 3)}-${digits.slice(3)}`;
  }
  if (digits.length <= 10) {
    return `(${digits.slice(0, 3)}) ${digits.slice(3, 6)}-${digits.slice(6)}`;
  }
  return `+${digits.slice(0, 1)} (${digits.slice(1, 4)}) ${digits.slice(4, 7)}-${digits.slice(7, 11)}`;
}

export function findContactByPhone(contacts: Contact[], phone: string): Contact | undefined {
  const target = normalizeDigits(phone);
  if (!target) return undefined;
  const targetLast10 = target.length > 10 ? target.slice(-10) : target;

  return contacts.find((c) => {
    const candidate = normalizeDigits(c.phone);
    if (!candidate) return false;
    const candidateLast10 = candidate.length > 10 ? candidate.slice(-10) : candidate;
    return candidate === target || (targetLast10.length >= 7 && candidateLast10 === targetLast10);
  });
}

export function formatCallDuration(totalSeconds: number): string {
  const safe = Math.max(0, Math.floor(totalSeconds));
  const hours = Math.floor(safe / 3600);
  const mins = Math.floor((safe % 3600) / 60);
  const secs = safe % 60;
  const mm = String(mins).padStart(2, '0');
  const ss = String(secs).padStart(2, '0');
  if (hours > 0) {
    return `${hours}:${mm}:${ss}`;
  }
  return `${mm}:${ss}`;
}

export function formatShortDuration(totalSeconds: number): string {
  if (totalSeconds <= 0) return '0s';
  const mins = Math.floor(totalSeconds / 60);
  const secs = totalSeconds % 60;
  if (mins === 0) return `${secs}s`;
  if (secs === 0) return `${mins}m`;
  return `${mins}m ${secs}s`;
}

export function filterCallLogs(
  logs: CallLogItem[],
  filter: 'all' | 'missed',
  query: string,
): CallLogItem[] {
  const q = query.trim().toLowerCase();
  const qDigits = normalizeDigits(q);

  return logs.filter((item) => {
    if (filter === 'missed' && item.direction !== 'missed') {
      return false;
    }
    if (!q) return true;
    const nameMatch = item.name.toLowerCase().includes(q);
    const phoneMatch =
      item.phone.toLowerCase().includes(q) ||
      (qDigits.length > 0 && normalizeDigits(item.phone).includes(qDigits));
    return nameMatch || phoneMatch;
  });
}

export function sortAndFilterThreads(
  threads: MessageThread[],
  query: string,
): { pinned: MessageThread[]; regular: MessageThread[] } {
  const q = query.trim().toLowerCase();
  const filtered = threads.filter((t) => {
    if (!q) return true;
    if (t.name.toLowerCase().includes(q) || t.phone.toLowerCase().includes(q)) {
      return true;
    }
    return t.messages.some((m) => m.text.toLowerCase().includes(q));
  });

  return {
    pinned: filtered.filter((t) => t.pinned),
    regular: filtered.filter((t) => !t.pinned),
  };
}

export function groupContactsByLetter(
  contacts: Contact[],
  query: string,
): Array<{ letter: string; items: Contact[] }> {
  const q = query.trim().toLowerCase();
  const qDigits = normalizeDigits(q);

  const filtered = contacts
    .filter((c) => {
      if (!q) return true;
      return (
        c.name.toLowerCase().includes(q) ||
        (c.company && c.company.toLowerCase().includes(q)) ||
        c.phone.toLowerCase().includes(q) ||
        (qDigits.length > 0 && normalizeDigits(c.phone).includes(qDigits))
      );
    })
    .sort((a, b) => a.name.localeCompare(b.name));

  const map = new Map<string, Contact[]>();
  for (const contact of filtered) {
    const firstChar = contact.name.trim().charAt(0).toUpperCase();
    const letter = /[A-Z]/.test(firstChar) ? firstChar : '#';
    const existing = map.get(letter);
    if (existing) {
      existing.push(contact);
    } else {
      map.set(letter, [contact]);
    }
  }

  return Array.from(map.entries()).map(([letter, items]) => ({ letter, items }));
}

export function getInitials(name: string): string {
  const trimmed = name.trim();
  if (!trimmed) return '#';
  if (/^[+\d(]/.test(trimmed)) return '#';
  const parts = trimmed.split(/\s+/).filter(Boolean);
  if (parts.length === 0) return '#';
  if (parts.length === 1) return parts[0].slice(0, 2).toUpperCase();
  return `${parts[0][0]}${parts[parts.length - 1][0]}`.toUpperCase();
}
