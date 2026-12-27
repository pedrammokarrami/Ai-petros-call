import test from 'node:test';
import assert from 'node:assert/strict';
import {
  formatPhoneNumber,
  findContactByPhone,
  formatCallDuration,
  filterCallLogs,
  sortAndFilterThreads,
  groupContactsByLetter,
  getInitials,
} from './phoneLogic.ts';
import type { CallLogItem, Contact, MessageThread } from '../types';

const sampleContacts: Contact[] = [
  {
    id: 'c1',
    name: 'Elena Rostova',
    phone: '+1 (415) 555-0142',
    phoneLabel: 'mobile',
    avatarColor: '#007AFF',
    favorite: true,
    preferredRoute: 'audio',
    routeMode: 'server-routed',
    notes: 'Product lead',
  },
  {
    id: 'c2',
    name: 'Marcus Vance',
    phone: '(212) 555-0198',
    phoneLabel: 'work',
    avatarColor: '#34C759',
    favorite: false,
    preferredRoute: 'video',
    routeMode: 'carrier',
    notes: '',
  },
];

test('formatPhoneNumber handles partial, 7-digit, 10-digit, and DTMF strings', () => {
  assert.equal(formatPhoneNumber('415'), '415');
  assert.equal(formatPhoneNumber('5551234'), '555-1234');
  assert.equal(formatPhoneNumber('4155550142'), '(415) 555-0142');
  assert.equal(formatPhoneNumber('*67'), '*67');
});

test('findContactByPhone matches across formatting variants', () => {
  const found = findContactByPhone(sampleContacts, '4155550142');
  assert.equal(found?.id, 'c1');
  assert.equal(findContactByPhone(sampleContacts, '9999999999'), undefined);
});

test('formatCallDuration formats mm:ss and h:mm:ss cleanly', () => {
  assert.equal(formatCallDuration(0), '00:00');
  assert.equal(formatCallDuration(65), '01:05');
  assert.equal(formatCallDuration(3661), '1:01:01');
});

test('filterCallLogs filters by missed status and search query', () => {
  const logs: CallLogItem[] = [
    {
      id: 'l1',
      contactId: 'c1',
      name: 'Elena Rostova',
      phone: '+1 (415) 555-0142',
      direction: 'missed',
      routeMode: 'server-routed',
      timestamp: '2:41 PM',
      durationSec: 0,
      phoneLabel: 'mobile',
    },
    {
      id: 'l2',
      contactId: 'c2',
      name: 'Marcus Vance',
      phone: '(212) 555-0198',
      direction: 'outgoing',
      routeMode: 'carrier',
      timestamp: '11:18 AM',
      durationSec: 184,
      phoneLabel: 'work',
    },
  ];

  assert.equal(filterCallLogs(logs, 'all', '').length, 2);
  assert.equal(filterCallLogs(logs, 'missed', '').length, 1);
  assert.equal(filterCallLogs(logs, 'all', 'marcus')[0]?.id, 'l2');
  assert.equal(filterCallLogs(logs, 'missed', 'marcus').length, 0);
});

test('sortAndFilterThreads separates pinned and filters message contents', () => {
  const threads: MessageThread[] = [
    {
      id: 't1',
      name: 'Elena Rostova',
      phone: '+1 (415) 555-0142',
      pinned: true,
      unreadCount: 1,
      lastTimestamp: '2:45 PM',
      routeMode: 'server-routed',
      messages: [{ id: 'm1', sender: 'them', text: 'Send the deck over', timestamp: '2:45 PM' }],
    },
    {
      id: 't2',
      name: 'Marcus Vance',
      phone: '(212) 555-0198',
      pinned: false,
      unreadCount: 0,
      lastTimestamp: '1:10 PM',
      routeMode: 'carrier',
      messages: [{ id: 'm2', sender: 'me', text: 'See you at 4', timestamp: '1:10 PM' }],
    },
  ];

  const all = sortAndFilterThreads(threads, '');
  assert.equal(all.pinned.length, 1);
  assert.equal(all.regular.length, 1);

  const searchDeck = sortAndFilterThreads(threads, 'deck');
  assert.equal(searchDeck.pinned.length, 1);
  assert.equal(searchDeck.regular.length, 0);
});

test('groupContactsByLetter groups alphabetically and extracts initials', () => {
  const grouped = groupContactsByLetter(sampleContacts, '');
  assert.deepEqual(
    grouped.map((g) => g.letter),
    ['E', 'M'],
  );
  assert.equal(getInitials('Elena Rostova'), 'ER');
  assert.equal(getInitials('Voicemail'), 'VO');
  assert.equal(getInitials('+1 (415) 555-0199'), '#');
});
