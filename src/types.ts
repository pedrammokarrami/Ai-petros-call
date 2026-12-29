export type AppTab = 'recents' | 'messages' | 'contacts' | 'keypad';

export type CallDirection = 'incoming' | 'outgoing' | 'missed' | 'server-routed';
export type RouteMode = 'server-routed' | 'carrier';
export type AudioRouteOption = 'iPhone' | 'Speaker' | 'AirPods Pro' | 'Server Bridge';

export interface Contact {
  id: string;
  name: string;
  phone: string;
  phoneLabel: 'mobile' | 'work' | 'server-sip';
  email?: string;
  role?: string;
  company?: string;
  avatarUrl?: string;
  avatarColor: string;
  favorite: boolean;
  preferredRoute: 'audio' | 'video';
  routeMode: RouteMode;
  notes: string;
}

export interface CallLogItem {
  id: string;
  contactId?: string;
  name: string;
  phone: string;
  direction: CallDirection;
  routeMode: RouteMode;
  timestamp: string;
  durationSec: number;
  phoneLabel: string;
}

// Call reported by the Petros Call Android app (incoming, missed or placed from the web app).
export interface ServerCallRecord {
  id: string;
  phone: string;
  name: string;
  startedAt: string;
  endedAt?: string;
  direction: 'incoming' | 'outgoing' | 'missed';
  answered: boolean;
  durationSec: number;
  e2e?: boolean;
}

export type MessageAttachment =
  | { type: 'photo'; title: string; subtitle: string }
  | { type: 'location'; title: string; subtitle: string }
  | { type: 'voice'; duration: string };

export interface ChatMessage {
  id: string;
  sender: 'me' | 'them';
  text: string;
  timestamp: string;
  status?: 'Sending' | 'Delivered' | 'Read' | 'Server-Routed' | 'Failed';
  error?: string;
  attachment?: MessageAttachment;
  e2e?: boolean;
}

export interface MessageThread {
  id: string;
  contactId?: string;
  name: string;
  phone: string;
  pinned: boolean;
  unreadCount: number;
  lastTimestamp: string;
  routeMode: RouteMode;
  sim?: string;
  messages: ChatMessage[];
}

export interface ActiveCallState {
  contactId?: string;
  name: string;
  phone: string;
  avatarUrl?: string;
  avatarColor: string;
  routeMode: RouteMode;
  callKind: 'audio' | 'video';
  startedAtMs: number;
  muted: boolean;
  speaker: boolean;
  onHold: boolean;
  audioRoute: string;
  sim?: string;
}

export interface IncomingCallState {
  contactId?: string;
  name: string;
  phone: string;
  avatarUrl?: string;
  avatarColor: string;
  routeMode: RouteMode;
  callKind: 'audio' | 'video';
  expanded: boolean;
}
