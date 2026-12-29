import { useState, useEffect, useMemo, useRef } from 'react';
import { PhoneIncoming, Sun, Moon, Wifi, Radio, Download, Link2 } from 'lucide-react';
import type {
  ActiveCallState,
  AppTab,
  CallLogItem,
  Contact,
  IncomingCallState,
  MessageAttachment,
  MessageThread,
  RouteMode,
  ServerCallRecord,
} from './types';
import {
  api,
  ApiError,
  getToken,
  setToken,
  type AudioCheck,
  type DeviceSim,
  type ServerSnapshot,
} from './api';
import { findContactByPhone } from './utils/phoneLogic';
import { CallAudio } from './utils/callAudio';
import {
  deriveKey,
  ensureIdentity,
  fingerprint,
  isSealed,
  openText,
  sealText,
  storePeerKey,
} from './utils/e2e';
import {
  baseUrlOf,
  buildCandidates,
  nextTransport,
  normalizeBase,
  readSwitchParams,
  switchUrl,
  type TransportCandidate,
  type TransportKind,
} from './utils/transport';
import { DesktopSidebar, MobileBottomTabBar } from './components/Navigation';
import { TransportChip } from './components/TransportChip';
import { RecentsView } from './components/RecentsView';
import { MessagesView } from './components/MessagesView';
import { ContactsView } from './components/ContactsView';
import { KeypadView } from './components/KeypadView';
import { UnlockScreen, type PairScan } from './components/UnlockScreen';
import { PairingSheet } from './components/PairingSheet';
import { ActiveCallOverlay, IncomingCallOverlay } from './components/CallOverlays';

const AVATAR_COLORS = ['#007AFF', '#34C759', '#FF9500', '#AF52DE', '#FF2D55', '#5856D6', '#30B0C7', '#FF3B30'];

// Every contact comes from the paired phone's address book; nothing is hardcoded here.
function contactsFromServer(list: ServerSnapshot['contacts']): Contact[] {
  return (list || []).map((item, index) => ({
    id: item.id,
    name: item.name,
    phone: item.phone,
    phoneLabel: 'mobile',
    avatarColor: AVATAR_COLORS[index % AVATAR_COLORS.length],
    favorite: false,
    preferredRoute: 'audio',
    routeMode: 'server-routed',
    notes: '',
  }));
}

interface StartCallOptions {
  contactId?: string;
  name: string;
  phone: string;
  routeMode: RouteMode;
  callKind?: 'audio' | 'video';
  dialOnPhone?: boolean;
  fromPhone?: boolean;
  sim?: string;
}

export default function App() {
  const [darkMode, setDarkMode] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTab>('recents');
  const [globalRouteMode, setGlobalRouteMode] = useState<RouteMode>('server-routed');

  const [contacts, setContacts] = useState<Contact[]>([]);
  const [callLogs, setCallLogs] = useState<CallLogItem[]>([]);
  const [serverCalls, setServerCalls] = useState<ServerCallRecord[]>([]);
  const [threads, setThreads] = useState<MessageThread[]>([]);
  const [demoMode, setDemoMode] = useState(true);
  const [locked, setLocked] = useState<boolean | null>(null);
  const [unlockError, setUnlockError] = useState<string | null>(null);
  const [unlockHint, setUnlockHint] = useState<string | null>(null);
  const [device, setDevice] = useState<{
    id: string;
    name: string;
    model?: string | null;
    localUrls?: string[];
    bluetoothUrls?: string[];
    sims?: DeviceSim[];
    e2eKey?: string | null;
  } | null>(null);
  const [audioChecks, setAudioChecks] = useState<AudioCheck[]>([]);
  const [e2eFingerprint, setE2eFingerprint] = useState('');
  const [pairingOpen, setPairingOpen] = useState(false);
  const [reloadKey, setReloadKey] = useState(0);

  // Transport state: the page URL is always the transport that is loaded right
  // now. The cloud URL (learned from the query string on a local page or from
  // localStorage) and the pin survive switching between origins.
  const currentUrl = useMemo(() => baseUrlOf(window.location), []);
  const [cloudUrl, setCloudUrl] = useState<string>(() => {
    const fromQuery = readSwitchParams(window.location.search).cloudUrl;
    if (fromQuery) return fromQuery;
    if (window.location.protocol === 'https:') return currentUrl;
    try {
      return normalizeBase(window.localStorage.getItem('petros.transport.cloud') || '');
    } catch {
      return '';
    }
  });
  const [transportPin, setTransportPin] = useState<TransportKind | null>(() => {
    const fromQuery = readSwitchParams(window.location.search).pin;
    if (fromQuery) return fromQuery;
    try {
      const stored = window.localStorage.getItem('petros.transport.pin');
      return stored === 'web' || stored === 'wifi' || stored === 'bluetooth' ? stored : null;
    } catch {
      return null;
    }
  });

  const [activeThreadId, setActiveThreadId] = useState<string | null>(null);
  const [selectedContactId, setSelectedContactId] = useState<string | null>(null);
  const [prefillContactNumber, setPrefillContactNumber] = useState<string | null>(null);

  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [newMessageToken, setNewMessageToken] = useState(0);
  const [addContactToken, setAddContactToken] = useState(0);

  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCallState | null>(null);
  const [typingThreadIds, setTypingThreadIds] = useState<Record<string, boolean>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);
  const isLocked = locked === true;

  const timeoutsRef = useRef<number[]>([]);
  const callAudioRef = useRef<CallAudio | null>(null);
  const contactsRef = useRef<Contact[]>(contacts);
  contactsRef.current = contacts;
  const activeCallRef = useRef<ActiveCallState | null>(activeCall);
  activeCallRef.current = activeCall;
  const incomingCallRef = useRef<IncomingCallState | null>(incomingCall);
  incomingCallRef.current = incomingCall;
  // Incoming call overlay that came from the phone's ringing state, and the
  // active call overlay once the phone reported the same call in progress.
  const phoneIncomingRef = useRef(false);
  const phoneCallSeenRef = useRef(false);
  const phoneDialedRef = useRef(false);
  const nativeCallRef = useRef<(action: string, phone?: string) => void>(() => undefined);
  const startCallRef = useRef<((options: StartCallOptions) => void) | null>(null);
  const nativeSessionRef = useRef('');
  const e2eRef = useRef<{ key: CryptoKey; phoneKey: string; clientKey: string } | null>(null);
  const decryptCacheRef = useRef(new Map<string, string>());
  const snapshotSeqRef = useRef(0);

  const notifyNativeCaller = (name: string, phone: string) => {
    try {
      const handler = (
        window as unknown as {
          webkit?: { messageHandlers?: { petros?: { postMessage: (value: unknown) => void } } };
        }
      ).webkit?.messageHandlers?.petros;
      handler?.postMessage({ type: 'caller', name, phone });
    } catch {
      /* not inside the iPhone app */
    }
  };

  // The iPhone app hosts this page in a WKWebView: share the paired session token
  // with the native CallKit layer and let CallKit actions drive the call UI.
  const notifyNativeSession = () => {
    try {
      const handler = (
        window as unknown as {
          webkit?: { messageHandlers?: { petros?: { postMessage: (value: unknown) => void } } };
        }
      ).webkit?.messageHandlers?.petros;
      if (!handler) return;
      const token = getToken();
      const base = `${window.location.origin}${window.location.pathname.replace(/[^/]*$/, '')}`;
      const key = `${token}|${base}`;
      if (key === nativeSessionRef.current) return;
      nativeSessionRef.current = key;
      handler.postMessage({ type: 'session', token, base });
    } catch {
      /* not inside the iPhone app */
    }
  };

  const transportCandidates = useMemo(
    () =>
      buildCandidates({
        cloudUrl,
        localUrls: device?.localUrls || [],
        bluetoothUrls: device?.bluetoothUrls || [],
        currentUrl,
      }),
    [cloudUrl, device?.localUrls, device?.bluetoothUrls, currentUrl],
  );
  const transportRef = useRef({
    candidates: transportCandidates,
    pin: transportPin,
    cloudUrl,
  });
  transportRef.current = { candidates: transportCandidates, pin: transportPin, cloudUrl };

  // Persist the cloud address and the pin learned from the query string, and
  // strip them from the address bar so a reload does not repeat them.
  useEffect(() => {
    try {
      if (cloudUrl) window.localStorage.setItem('petros.transport.cloud', cloudUrl);
      if (transportPin) window.localStorage.setItem('petros.transport.pin', transportPin);
      else window.localStorage.removeItem('petros.transport.pin');
    } catch {
      /* storage may be unavailable */
    }
    const params = readSwitchParams(window.location.search);
    if (params.cloudUrl || params.pin) {
      try {
        const url = new URL(window.location.href);
        url.searchParams.delete('cloud');
        url.searchParams.delete('pin');
        window.history.replaceState(null, '', url.pathname + (url.search || '') + url.hash);
      } catch {
        /* ignore */
      }
    }
  }, [cloudUrl, transportPin]);

  const sameNumber = (a: string, b: string) => {
    const left = String(a || '').replace(/[^\d]/g, '');
    const right = String(b || '').replace(/[^\d]/g, '');
    return left.length > 0 && left === right;
  };

  // The iPhone app activates its AVAudioSession for calls started in this page as well
  // as for CallKit calls, so the microphone and speaker work inside the web view.
  const notifyNativeAudio = (active: boolean) => {
    try {
      const handler = (
        window as unknown as {
          webkit?: { messageHandlers?: { petros?: { postMessage: (value: unknown) => void } } };
        }
      ).webkit?.messageHandlers?.petros;
      handler?.postMessage({ type: 'audio', active });
    } catch {
      /* not inside the iPhone app */
    }
  };

  const stopCallAudio = () => {
    const hadAudio = Boolean(callAudioRef.current);
    callAudioRef.current?.stop();
    callAudioRef.current = null;
    if (hadAudio) notifyNativeAudio(false);
  };

  // End-to-end encryption helpers: derive the session key from this browser's
  // identity and the phone's public key, then open sealed message/call text.
  const ensureE2e = async (phoneKey: string | null | undefined) => {
    if (!phoneKey) {
      e2eRef.current = null;
      setE2eFingerprint('');
      return null;
    }
    try {
      const identity = await ensureIdentity();
      const key = await deriveKey(identity, phoneKey);
      e2eRef.current = { key, phoneKey, clientKey: identity.publicKey };
      storePeerKey(phoneKey);
      setE2eFingerprint(await fingerprint(identity.publicKey, phoneKey));
      try {
        await api.registerE2eKey(identity.publicKey);
      } catch {
        /* not paired yet; the session uploads its key once it is unlocked */
      }
      return e2eRef.current;
    } catch {
      e2eRef.current = null;
      setE2eFingerprint('');
      return null;
    }
  };

  const decodeText = async (e2e: boolean | undefined, value: string): Promise<string> => {
    if (!e2e || !isSealed(value)) return value;
    const cached = decryptCacheRef.current.get(value);
    if (cached !== undefined) return cached;
    const key = e2eRef.current?.key;
    if (!key) return 'Encrypted message (pair again to read)';
    const plain = await openText(key, value);
    if (plain === null) return 'Encrypted message (wrong key)';
    if (decryptCacheRef.current.size > 2000) decryptCacheRef.current.clear();
    decryptCacheRef.current.set(value, plain);
    return plain;
  };

  const decodeThreads = async (list: MessageThread[]): Promise<MessageThread[]> => {
    if (!Array.isArray(list) || !list.some((t) => t.messages.some((m) => m.e2e))) return list;
    return Promise.all(
      list.map(async (thread) => ({
        ...thread,
        messages: await Promise.all(
          thread.messages.map(async (message) => ({
            ...message,
            text: await decodeText(message.e2e, message.text),
          })),
        ),
      })),
    );
  };

  const decodeCalls = async (list: ServerCallRecord[]): Promise<ServerCallRecord[]> => {
    if (!list.some((call) => call.e2e)) return list;
    return Promise.all(
      list.map(async (call) => {
        if (!call.e2e) return call;
        const phone = await decodeText(true, call.phone);
        const name = call.name === call.phone ? phone : await decodeText(true, call.name);
        return { ...call, phone, name };
      }),
    );
  };

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

  useEffect(() => {
    const win = window as unknown as {
      petrosCallAction?: (action: string, phone?: string) => void;
    };
    win.petrosCallAction = (action: string, phone?: string) => nativeCallRef.current(action, phone);
    return () => {
      delete win.petrosCallAction;
    };
  }, []);

  useEffect(() => {
    if (locked === false) notifyNativeSession();
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [locked, device?.id]);

  useEffect(() => {
    return () => callAudioRef.current?.stop();
  }, []);

  useEffect(() => {
    if (isLocked) return undefined;
    let cancelled = false;
    let wasOnline = true;

    const applySnapshot = (snapshot: ServerSnapshot) => {
      if (cancelled || !Array.isArray(snapshot.threads)) return;
      const seq = ++snapshotSeqRef.current;
      void (async () => {
        if (snapshot.device) {
          const phoneKey = snapshot.device.e2eKey ?? null;
          if ((phoneKey || '') !== (e2eRef.current?.phoneKey || '')) {
            await ensureE2e(phoneKey);
          }
        }
        const threads = await decodeThreads(snapshot.threads);
        const nextContacts = contactsFromServer(snapshot.contacts);
        const calls = await decodeCalls(Array.isArray(snapshot.calls) ? snapshot.calls : []);
        let phoneCall = snapshot.activeCall ?? null;
        if (phoneCall?.phone && isSealed(phoneCall.phone)) {
          phoneCall = { ...phoneCall, phone: await decodeText(true, phoneCall.phone) };
        }
        let inbound = snapshot.inbound;
        if (inbound && isSealed(inbound.text)) {
          inbound = { ...inbound, text: await decodeText(true, inbound.text) };
        }
        let inboundCall = snapshot.inboundCall;
        if (inboundCall?.phone && isSealed(inboundCall.phone)) {
          inboundCall = { ...inboundCall, phone: await decodeText(true, inboundCall.phone) };
        }
        if (cancelled || seq !== snapshotSeqRef.current) return;

        setLocked(false);
        setThreads(threads);
        setDemoMode(Boolean(snapshot.demo));
        setServerCalls(calls);
        setContacts(nextContacts);
        setAudioChecks(Array.isArray(snapshot.audioChecks) ? snapshot.audioChecks : []);
        if (snapshot.device) {
          setDevice({
            id: snapshot.device.id,
            name: snapshot.device.name,
            model: snapshot.device.model ?? null,
            localUrls: snapshot.device.localUrls || [],
            bluetoothUrls: snapshot.device.bluetoothUrls || [],
            sims: snapshot.device.sims || [],
            e2eKey: snapshot.device.e2eKey ?? null,
          });
        }
        setActiveThreadId((current) => current ?? threads[0]?.id ?? null);
        if (snapshot.sendError) {
          showToast(`SMS not sent: ${snapshot.sendError}`);
        }
        // The phone's live call state: rings the web phone, joins a call the phone
        // answered or placed itself, and closes the overlay when the call ends.
        if (phoneCall?.ringing && !activeCallRef.current && !incomingCallRef.current) {
          const contact = findContactByPhone(nextContacts, phoneCall.phone);
          const callerName = contact?.name ?? phoneCall.phone;
          phoneIncomingRef.current = true;
          notifyNativeCaller(callerName, phoneCall.phone);
          setIncomingCall({
            contactId: contact?.id,
            name: callerName,
            phone: contact?.phone ?? phoneCall.phone,
            avatarUrl: contact?.avatarUrl,
            avatarColor: contact?.avatarColor ?? '#007AFF',
            routeMode: 'server-routed',
            callKind: 'audio',
            expanded: false,
          });
        } else if (
          phoneCall?.ringing &&
          incomingCallRef.current &&
          phoneIncomingRef.current &&
          phoneCall.phone !== incomingCallRef.current.phone
        ) {
          const current = phoneCall;
          const contact = findContactByPhone(nextContacts, current.phone);
          setIncomingCall((prev) =>
            prev
              ? {
                  ...prev,
                  contactId: contact?.id ?? prev.contactId,
                  name: contact?.name ?? current.phone,
                  phone: contact?.phone ?? current.phone,
                }
              : prev,
          );
        }
        if (
          phoneCall &&
          activeCallRef.current &&
          sameNumber(phoneCall.phone, activeCallRef.current.phone)
        ) {
          phoneCallSeenRef.current = true;
        }
        if (
          phoneCall &&
          !phoneCall.ringing &&
          !activeCallRef.current &&
          !phoneDialedRef.current &&
          !phoneCallSeenRef.current
        ) {
          // The call was answered on the phone (or placed from the phone's own dialer):
          // close the ringing screen and bring up the live call here with its audio.
          const wasRingingHere = Boolean(incomingCallRef.current && phoneIncomingRef.current);
          if (wasRingingHere) {
            phoneIncomingRef.current = false;
            setIncomingCall(null);
          }
          if (phoneCall.direction === 'outgoing' || phoneCall.answered || wasRingingHere) {
            const contact = findContactByPhone(nextContacts, phoneCall.phone);
            phoneCallSeenRef.current = true;
            startCallRef.current?.({
              contactId: contact?.id,
              name: contact?.name ?? phoneCall.phone,
              phone: contact?.phone ?? phoneCall.phone,
              routeMode: 'server-routed',
              dialOnPhone: false,
              fromPhone: true,
            });
          }
        }
        if (!phoneCall) {
          if (phoneIncomingRef.current && incomingCallRef.current) {
            phoneIncomingRef.current = false;
            setIncomingCall(null);
          }
          if (phoneCallSeenRef.current && activeCallRef.current) {
            phoneCallSeenRef.current = false;
            phoneDialedRef.current = false;
            stopCallAudio();
            setActiveCall(null);
          }
        }
        if (inboundCall) {
          if (inboundCall.direction === 'missed') {
            showToast(`Missed call · ${inboundCall.phone}`);
          }
        }
        if (inbound) {
          const { threadId, name, text } = inbound;
          setTypingThreadIds((curr) => ({ ...curr, [threadId]: false }));
          if (typeof document !== 'undefined' && document.hidden) {
            if (typeof Notification !== 'undefined' && Notification.permission === 'granted') {
              new Notification(name, { body: text });
            }
          }
          showToast(`New message from ${name}`);
        }
      })();
    };

    const handleStatus = (isOnline: boolean) => {
      if (cancelled || isOnline === wasOnline) return;
      wasOnline = isOnline;
      showToast(isOnline ? 'Reconnected to Petros Call' : 'Server unreachable — retrying…');
      if (isOnline) return;
      // Automatic transport fallback: Web -> WiFi -> Bluetooth -> Web. A pinned
      // transport wins; when it is already the one loaded, stay on it.
      const state = transportRef.current;
      const target = nextTransport(state.candidates, currentUrl, state.pin);
      if (!target) return;
      const guardKey = `petros.fallback.${target.url}`;
      let last = 0;
      try {
        last = Number(window.sessionStorage.getItem(guardKey) || '0');
      } catch {
        last = 0;
      }
      if (Date.now() - last < 60000) return;
      window.setTimeout(() => {
        if (cancelled || wasOnline) return;
        try {
          window.sessionStorage.setItem(guardKey, String(Date.now()));
        } catch {
          /* ignore */
        }
        window.location.href = switchUrl(target, state.cloudUrl, state.pin);
      }, 8000);
    };

    const handleError = (err: unknown) => {
      if (cancelled) return;
      if (err instanceof ApiError && err.status === 401) {
        setLocked(true);
        return;
      }
      handleStatus(false);
    };

    // A 401 inside the poll must not kick an unlocked screen back to the lock page.
    const handleErrorSoft = (err: unknown) => {
      if (cancelled) return;
      handleStatus(false);
      void err;
    };

    let unsubscribe: (() => void) | null = null;
    let poll = 0;

    const startRealtime = () => {
      if (cancelled || unsubscribe) return;
      unsubscribe = api.subscribe(applySnapshot, handleStatus);
      poll = window.setInterval(() => {
        api
          .state()
          .then((snapshot) => {
            applySnapshot(snapshot);
            handleStatus(true);
          })
          .catch(handleErrorSoft);
      }, 5000);
    };

    api
      .state()
      .then((snapshot) => {
        applySnapshot(snapshot);
        handleStatus(true);
        startRealtime();
      })
      .catch(handleError);

    return () => {
      cancelled = true;
      unsubscribe?.();
      window.clearInterval(poll);
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [isLocked, reloadKey]);

  useEffect(() => {
    return () => {
      timeoutsRef.current.forEach((id) => window.clearTimeout(id));
    };
  }, []);

  const showToast = (msg: string) => {
    setToastMessage(msg);
    const id = window.setTimeout(() => {
      setToastMessage((curr) => (curr === msg ? null : curr));
    }, 3200);
    timeoutsRef.current.push(id);
  };

  const callTimestampLabel = (iso?: string) => {
    const date = iso ? new Date(iso) : new Date();
    if (Number.isNaN(date.getTime())) return 'Just now';
    const now = new Date();
    if (date.toDateString() === now.toDateString()) {
      return date.toLocaleTimeString([], { hour: 'numeric', minute: '2-digit' });
    }
    const yesterday = new Date(now);
    yesterday.setDate(now.getDate() - 1);
    if (date.toDateString() === yesterday.toDateString()) return 'Yesterday';
    return date.toLocaleDateString([], { month: 'short', day: 'numeric' });
  };

  // Calls reported by the Android app appear in Recents ahead of the local log.
  const serverCallLogs: CallLogItem[] = serverCalls.map((call) => {
    const contact = findContactByPhone(contacts, call.phone);
    return {
      id: `srv-${call.id}`,
      contactId: contact?.id,
      name: contact?.name ?? call.name,
      phone: call.phone,
      direction: call.direction,
      routeMode: 'server-routed',
      timestamp: callTimestampLabel(call.endedAt || call.startedAt),
      durationSec: call.durationSec,
      phoneLabel: 'mobile',
    };
  });
  const displayCallLogs = [...serverCallLogs, ...callLogs];

  const missedCount = displayCallLogs.filter((l) => l.direction === 'missed').length;
  const unreadMessagesCount = threads.reduce((acc, t) => acc + t.unreadCount, 0);
  const activeSim = activeCall?.sim
    ? (device?.sims || []).find((sim) => sim.id === activeCall.sim)
    : undefined;
  const activeCallLineLabel = activeSim
    ? `${typeof activeSim.slot === 'number' ? `SIM ${activeSim.slot + 1}` : `SIM ${activeSim.id}`}${
        activeSim.name ? ` · ${activeSim.name}` : ''
      }`
    : '';

  const switchTransport = (candidate: TransportCandidate) => {
    if (candidate.url === currentUrl) return;
    window.location.href = switchUrl(candidate, cloudUrl, transportPin);
  };

  const pinTransport = (kind: TransportKind | null) => {
    setTransportPin(kind);
    if (!kind) return;
    const candidate = transportCandidates.find((item) => item.kind === kind);
    if (candidate && candidate.url !== currentUrl) {
      window.location.href = switchUrl(candidate, cloudUrl, kind);
    }
  };

  const startCall = ({
    contactId,
    name,
    phone,
    routeMode,
    callKind = 'audio',
    dialOnPhone = true,
    fromPhone = false,
    sim,
  }: StartCallOptions) => {
    const contact =
      contacts.find((c) => c.id === contactId) ?? findContactByPhone(contacts, phone);
    const targetPhone = contact?.phone ?? phone;
    const chosenSim = sim || threads.find((t) => t.phone === targetPhone)?.sim;

    // Warn before a call when this phone model is known to have one-way or failed call audio.
    const modelCheck = device?.model
      ? audioChecks.find((check) => check.model === device.model)
      : undefined;
    if (modelCheck && (modelCheck.result === 'one-way' || modelCheck.result === 'fail')) {
      showToast(
        modelCheck.result === 'one-way'
          ? `Heads up: call audio on ${modelCheck.model} was one-way in the last check`
          : `Heads up: call audio on ${modelCheck.model} failed the last check`,
      );
    }

    // The paired Android phone with the SIM places the real call (not when answering one),
    // with the number sealed once the E2E key is shared.
    if (dialOnPhone && targetPhone) {
      void (async () => {
        if (!e2eRef.current && device?.e2eKey) await ensureE2e(device.e2eKey);
        const key = e2eRef.current?.key;
        const result = key
          ? await api.dial(await sealText(key, targetPhone), contact?.name ?? name, chosenSim, true)
          : await api.dial(targetPhone, contact?.name ?? name, chosenSim);
        if (result.queued === false) {
          showToast('No Android phone is paired to place the call');
          return;
        }
        if (result.commandId) {
          const commandId = result.commandId;
          timeoutsRef.current.push(
            window.setTimeout(() => {
              void api
                .commandStatus(commandId)
                .then((status) => {
                  if (status.command?.status === 'failed') {
                    showToast(
                      `Call failed: ${status.command.error || 'the phone could not place it'}`,
                    );
                  }
                })
                .catch(() => undefined);
            }, 4000),
          );
        }
      })().catch((err: unknown) => {
        showToast(`Call failed: ${err instanceof Error ? err.message : 'unknown error'}`);
      });
    }

    phoneIncomingRef.current = false;
    phoneCallSeenRef.current = fromPhone;
    phoneDialedRef.current = dialOnPhone;
    setIncomingCall(null);
    setActiveCall({
      contactId: contact?.id ?? contactId,
      name: contact?.name ?? name,
      phone: contact?.phone ?? phone,
      avatarUrl: contact?.avatarUrl,
      avatarColor: contact?.avatarColor ?? '#007AFF',
      routeMode,
      callKind,
      startedAtMs: Date.now(),
      muted: false,
      speaker: false,
      onHold: false,
      audioRoute: 'Connecting audio…',
      sim: chosenSim,
    });

    // Live two-way call audio with the paired phone over the server relay.
    stopCallAudio();
    if (device?.id) {
      const ble = (
        window as unknown as {
          petrosBle?: {
            isConnected?: () => boolean;
            sendAudio?: (bytes: Uint8Array) => void;
            onAudio?: (handler: (bytes: Uint8Array) => void) => () => void;
          };
        }
      ).petrosBle;
      const bleConnected = Boolean(ble?.isConnected?.());
      const audio = new CallAudio({
        deviceId: device.id,
        token: getToken(),
        e2eKey: e2eRef.current?.key ?? null,
        ...(bleConnected && ble?.sendAudio && ble?.onAudio
          ? {
              external: {
                send: (bytes: Uint8Array) => ble.sendAudio?.(bytes),
                onFrame: (handler: (bytes: Uint8Array) => void) =>
                  ble.onAudio?.(handler) ?? (() => undefined),
              },
            }
          : {}),
        onStatus: (label) => {
          setActiveCall((prev) => (prev ? { ...prev, audioRoute: label } : prev));
        },
      });
      callAudioRef.current = audio;
      notifyNativeAudio(true);
      void audio.start();
    }
  };

  const endActiveCall = (durationSec: number) => {
    if (!activeCall) return;
    const onPhone = phoneDialedRef.current || phoneCallSeenRef.current;
    phoneDialedRef.current = false;
    phoneCallSeenRef.current = false;
    stopCallAudio();
    if (onPhone) api.callAction('end', activeCall.phone).catch(() => undefined);
    const newLog: CallLogItem = {
      id: `call-${Date.now()}`,
      contactId: activeCall.contactId,
      name: activeCall.name,
      phone: activeCall.phone,
      direction:
        activeCall.routeMode === 'server-routed' ? 'server-routed' : 'outgoing',
      routeMode: activeCall.routeMode,
      timestamp: 'Just now',
      durationSec,
      phoneLabel: 'mobile',
    };
    setCallLogs((prev) => [newLog, ...prev]);
    setActiveCall(null);
  };
  startCallRef.current = startCall;

  const triggerIncomingDemoCall = () => {
    const caller = contacts[0];
    if (!caller) {
      showToast('Sync contacts from the phone first');
      return;
    }
    phoneIncomingRef.current = false;
    setIncomingCall({
      contactId: caller.id,
      name: caller.name,
      phone: caller.phone,
      avatarUrl: caller.avatarUrl,
      avatarColor: caller.avatarColor,
      routeMode: globalRouteMode,
      callKind: 'audio',
      expanded: false,
    });
  };

  const acceptIncomingCall = () => {
    if (!incomingCall) return;
    const fromPhone = phoneIncomingRef.current;
    phoneIncomingRef.current = false;
    if (fromPhone && device?.id) {
      api.callAction('answer', incomingCall.phone).catch(() => undefined);
    }
    startCall({
      contactId: incomingCall.contactId,
      name: incomingCall.name,
      phone: incomingCall.phone,
      routeMode: incomingCall.routeMode,
      callKind: incomingCall.callKind,
      dialOnPhone: false,
      fromPhone,
    });
  };

  const declineIncomingCall = () => {
    if (!incomingCall) return;
    const fromPhone = phoneIncomingRef.current;
    phoneIncomingRef.current = false;
    if (fromPhone && device?.id) {
      api.callAction('end', incomingCall.phone).catch(() => undefined);
    }
    const missedLog: CallLogItem = {
      id: `call-${Date.now()}`,
      contactId: incomingCall.contactId,
      name: incomingCall.name,
      phone: incomingCall.phone,
      direction: 'missed',
      routeMode: incomingCall.routeMode,
      timestamp: 'Just now',
      durationSec: 0,
      phoneLabel: 'mobile',
    };
    setCallLogs((prev) => [missedLog, ...prev]);
    setIncomingCall(null);
  };

  nativeCallRef.current = (action: string, phone?: string) => {
    if (action === 'answer') {
      if (incomingCall) {
        acceptIncomingCall();
        return;
      }
      // CallKit can deliver the answer before the first state snapshot arrived in the
      // page; answer the phone call by its number and open the live call overlay.
      if (phone) {
        if (device?.id) api.callAction('answer', phone).catch(() => undefined);
        phoneIncomingRef.current = false;
        startCall({
          name: phone,
          phone,
          routeMode: 'server-routed',
          dialOnPhone: false,
          fromPhone: true,
        });
      }
      return;
    }
    if (action === 'mute' || action === 'unmute') {
      const muted = action === 'mute';
      callAudioRef.current?.setMuted(muted);
      setActiveCall((prev) => (prev ? { ...prev, muted } : prev));
      return;
    }
    if (action === 'decline' || action === 'end') {
      if (incomingCall) {
        declineIncomingCall();
        return;
      }
      if (activeCall) {
        const durationSec = Math.floor((Date.now() - activeCall.startedAtMs) / 1000);
        endActiveCall(durationSec);
        return;
      }
      if (phone) api.callAction('end', phone).catch(() => undefined);
    }
  };

  const openOrCreateThread = (
    name: string,
    phone: string,
    contactId?: string,
  ): string => {
    const existing = threads.find(
      (t) =>
        (contactId && t.contactId === contactId) ||
        t.phone === phone ||
        t.name.toLowerCase() === name.toLowerCase(),
    );
    if (existing) {
      setThreads((prev) =>
        prev.map((t) => (t.id === existing.id ? { ...t, unreadCount: 0 } : t)),
      );
      setActiveThreadId(existing.id);
      api.markRead(existing.id).catch(() => undefined);
      return existing.id;
    }

    const newId = `th-${Date.now()}`;
    const newThread: MessageThread = {
      id: newId,
      contactId,
      name,
      phone,
      pinned: false,
      unreadCount: 0,
      lastTimestamp: 'Just now',
      routeMode: globalRouteMode,
      messages: [],
    };
    setThreads((prev) => [newThread, ...prev]);
    setActiveThreadId(newId);
    api
      .openThread({ id: newId, name, phone, contactId })
      .then(async (snapshot) => setThreads(await decodeThreads(snapshot.threads)))
      .catch(() => showToast('Could not create the conversation'));
    return newId;
  };

  const handleNavigateToMessage = (
    contactId?: string,
    name?: string,
    phone?: string,
  ) => {
    const contact =
      contacts.find((c) => c.id === contactId) ??
      (phone ? findContactByPhone(contacts, phone) : undefined);
    const targetName = contact?.name ?? name ?? phone ?? 'Unknown';
    const targetPhone = contact?.phone ?? phone ?? '';
    openOrCreateThread(targetName, targetPhone, contact?.id ?? contactId);
    setActiveTab('messages');
  };

  const handleSelectThread = (threadId: string) => {
    setActiveThreadId(threadId);
    setThreads((prev) =>
      prev.map((t) => (t.id === threadId ? { ...t, unreadCount: 0 } : t)),
    );
    api.markRead(threadId).catch(() => undefined);
  };

  const handleSendMessage = (
    threadId: string,
    text: string,
    attachment?: MessageAttachment,
    sim?: string,
  ) => {
    const msgId = `m-${Date.now()}`;
    const nowLabel = new Date().toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });
    const chosenSim = sim || threads.find((t) => t.id === threadId)?.sim;

    setThreads((prev) =>
      prev.map((t) =>
        t.id === threadId
          ? {
              ...t,
              lastTimestamp: nowLabel,
              unreadCount: 0,
              messages: [
                ...t.messages,
                {
                  id: msgId,
                  sender: 'me',
                  text,
                  timestamp: nowLabel,
                  status: 'Sending',
                  attachment,
                },
              ],
            }
          : t,
      ),
    );

    if (demoMode) {
      const t1 = window.setTimeout(() => {
        setTypingThreadIds((curr) => ({ ...curr, [threadId]: true }));
      }, 550);
      const t2 = window.setTimeout(() => {
        setTypingThreadIds((curr) => ({ ...curr, [threadId]: false }));
      }, 2300);
      timeoutsRef.current.push(t1, t2);
    }

    void (async () => {
      try {
        if (!e2eRef.current && device?.e2eKey) await ensureE2e(device.e2eKey);
        const key = e2eRef.current?.key;
        const sealed = key && text ? await sealText(key, text) : text;
        const snapshot = await api.send(threadId, sealed, attachment, chosenSim, Boolean(key && text));
        setThreads(await decodeThreads(snapshot.threads));
        if (Array.isArray(snapshot.audioChecks)) setAudioChecks(snapshot.audioChecks);
      } catch (err) {
        if (err instanceof ApiError && err.status === 400) {
          showToast('Message not sent — encryption key missing, pair again');
        } else {
          showToast('Message not sent — server unreachable');
        }
      }
    })();
  };

  const handleSelectThreadSim = (threadId: string, sim: string) => {
    setThreads((prev) => prev.map((t) => (t.id === threadId ? { ...t, sim } : t)));
    api
      .setThreadSim(threadId, sim)
      .then(async (snapshot) => setThreads(await decodeThreads(snapshot.threads)))
      .catch(() => showToast('Could not save the SIM choice'));
  };

  const handleQuickMessageFromCall = (replyText: string) => {
    if (!incomingCall) return;
    const threadId = openOrCreateThread(
      incomingCall.name,
      incomingCall.phone,
      incomingCall.contactId,
    );
    handleSendMessage(threadId, replyText);
    declineIncomingCall();
    showToast(`Sent reply to ${incomingCall.name}`);
  };

  const handleMobileFloatingAction = () => {
    if (activeTab === 'messages') {
      setNewMessageToken((n) => n + 1);
    } else if (activeTab === 'contacts') {
      setAddContactToken((n) => n + 1);
    } else if (activeTab === 'keypad') {
      setActiveTab('contacts');
      setSearchFocusToken((n) => n + 1);
    } else {
      setSearchFocusToken((n) => n + 1);
    }
  };

  const handleUnlock = async (code: string, scan?: PairScan) => {
    try {
      const identity = await ensureIdentity();
      const pair = await api.pair(code, {
        deviceId: scan?.deviceId,
        publicKey: identity.publicKey,
      });
      setToken(pair.token);
      const snapshot = await api.state();
      const phoneKey = snapshot.device?.e2eKey ?? pair.phoneKey ?? null;
      if (scan?.key && phoneKey && scan.key !== phoneKey) {
        setUnlockError('The QR code encryption key does not match the phone. Scan a fresh code.');
        throw new Error('qr key mismatch');
      }
      const peerKey = phoneKey ?? scan?.key ?? null;
      if (peerKey) {
        const key = await deriveKey(identity, peerKey);
        e2eRef.current = { key, phoneKey: peerKey, clientKey: identity.publicKey };
        storePeerKey(peerKey);
        setE2eFingerprint(await fingerprint(identity.publicKey, peerKey));
      } else {
        e2eRef.current = null;
        setE2eFingerprint('');
      }
      setUnlockError(null);
      setUnlockHint(null);
      setDevice({
        id: snapshot.device?.id ?? pair.deviceId,
        name: snapshot.device?.name ?? pair.name,
        model: snapshot.device?.model ?? null,
        localUrls: snapshot.device?.localUrls || [],
        bluetoothUrls: snapshot.device?.bluetoothUrls || [],
        sims: snapshot.device?.sims || [],
        e2eKey: snapshot.device?.e2eKey ?? peerKey,
      });
      setAudioChecks(Array.isArray(snapshot.audioChecks) ? snapshot.audioChecks : []);
      setLocked(false);
      setThreads(await decodeThreads(snapshot.threads));
      setDemoMode(Boolean(snapshot.demo));
      setReloadKey((k) => k + 1);
      notifyNativeSession();
    } catch (err) {
      if (err instanceof ApiError && err.status === 401) {
        setUnlockError('That code is wrong or already expired. Read the fresh code on your phone.');
      } else if (err instanceof ApiError && err.status === 429) {
        setUnlockError('Too many wrong tries. Wait a few minutes and try again.');
      } else if (err instanceof ApiError && err.status === 400) {
        setUnlockError('Enter all 6 digits of the code shown on your phone.');
      } else if (!(err instanceof Error && err.message === 'qr key mismatch')) {
        setUnlockError('Server unreachable. Try again in a moment.');
      }
      throw err;
    }
  };

  const closeSession = async (hint: string) => {
    stopCallAudio();
    try {
      await api.logout();
    } catch {
      /* the browser is signed out locally even if the server call fails */
    }
    setToken('');
    setThreads([]);
    setServerCalls([]);
    setActiveThreadId(null);
    setDevice(null);
    e2eRef.current = null;
    decryptCacheRef.current.clear();
    storePeerKey('');
    setE2eFingerprint('');
    setPairingOpen(false);
    setUnlockError(null);
    setUnlockHint(hint);
    setLocked(true);
    notifyNativeSession();
  };

  if (locked === true) {
    return <UnlockScreen onUnlocked={handleUnlock} error={unlockError} hint={unlockHint} />;
  }

  if (locked === null) {
    return (
      <div className="h-dvh w-screen flex items-center justify-center bg-gradient-to-br from-[#ECEFF6] via-[#F2F3F8] to-[#E6ECF5] dark:from-[#06070A] dark:via-[#0B0C10] dark:to-[#11131A]">
        <div className="liquid-glass h-11 px-5 rounded-full flex items-center gap-2 text-[14px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
          <Radio className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" aria-hidden="true" />
          Relay
        </div>
      </div>
    );
  }

  return (
    <div className="h-dvh w-screen overflow-hidden flex flex-col md:flex-row bg-gradient-to-br from-[#ECEFF6] via-[#F2F3F8] to-[#E6ECF5] dark:from-[#06070A] dark:via-[#0B0C10] dark:to-[#11131A] text-[#1C1C1E] dark:text-[#F2F2F7]">
      {/* Desktop Floating Liquid Glass Sidebar */}
      <DesktopSidebar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        missedCount={missedCount}
        unreadMessagesCount={unreadMessagesCount}
        darkMode={darkMode}
        onToggleDarkMode={() => setDarkMode((d) => !d)}
        globalRouteMode={globalRouteMode}
        onToggleGlobalRouteMode={() =>
          setGlobalRouteMode((m) => (m === 'server-routed' ? 'carrier' : 'server-routed'))
        }
        onTriggerIncomingCall={triggerIncomingDemoCall}
        paired={Boolean(device)}
        deviceName={device?.name}
        onOpenPairing={() => setPairingOpen(true)}
        transportSlot={
          <TransportChip
            candidates={transportCandidates}
            currentUrl={currentUrl}
            pinned={transportPin}
            onPin={pinTransport}
            onSwitch={switchTransport}
          />
        }
      />

      {/* Main Workspace */}
      <div className="flex-1 flex flex-col min-w-0 h-full overflow-hidden">
        {/* Compact Mobile Top Utility Capsule Bar (44px) */}
        <header className="md:hidden h-12 shrink-0 px-3 flex items-center justify-between bg-transparent z-20">
          <div className="liquid-glass h-9 px-3 rounded-full flex items-center gap-2">
            <div className="w-5 h-5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] flex items-center justify-center text-white">
              <Radio className="w-3 h-3" aria-hidden="true" />
            </div>
            <span className="font-display text-[14px] font-bold tracking-tight whitespace-nowrap">
              Relay
            </span>
          </div>

          <div className="flex items-center gap-1.5">
            <TransportChip
              candidates={transportCandidates}
              currentUrl={currentUrl}
              pinned={transportPin}
              onPin={pinTransport}
              onSwitch={switchTransport}
            />

            <button
              type="button"
              onClick={() =>
                setGlobalRouteMode((m) =>
                  m === 'server-routed' ? 'carrier' : 'server-routed',
                )
              }
              aria-label="Toggle server-routed connection"
              className="liquid-glass-orb h-9 px-3 rounded-full flex items-center gap-1.5 text-[12px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]"
            >
              <Wifi
                className={`w-3.5 h-3.5 ${
                  globalRouteMode === 'server-routed'
                    ? 'text-[#34C759]'
                    : 'text-[#FF9500]'
                }`}
              />
              <span className="hidden min-[400px]:inline">{globalRouteMode === 'server-routed' ? 'Server HD' : 'Carrier'}</span>
            </button>

            <button
              type="button"
              onClick={() => setPairingOpen(true)}
              aria-label="Phone pairing"
              className="liquid-glass-orb w-9 h-9 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF]"
            >
              <Link2 className="w-4 h-4" />
            </button>

            <a
              href="api/apk"
              download="petros-call.apk"
              aria-label="Download Android app"
              className="liquid-glass-orb w-9 h-9 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF]"
            >
              <Download className="w-4 h-4" />
            </a>

            <button
              type="button"
              onClick={triggerIncomingDemoCall}
              aria-label="Simulate incoming call"
              className="liquid-glass-orb w-9 h-9 rounded-full flex items-center justify-center text-[#34C759]"
            >
              <PhoneIncoming className="w-4 h-4" />
            </button>

            <button
              type="button"
              onClick={() => setDarkMode((d) => !d)}
              aria-label={darkMode ? 'Switch to light mode' : 'Switch to dark mode'}
              className="liquid-glass-orb w-9 h-9 rounded-full flex items-center justify-center text-[#3A3A3C] dark:text-[#E5E5EA]"
            >
              {darkMode ? (
                <Sun className="w-4 h-4" />
              ) : (
                <Moon className="w-4 h-4" />
              )}
            </button>
          </div>
        </header>

        {/* Active Tab Viewport */}
        <main className="flex-1 min-h-0 overflow-hidden">
          {activeTab === 'recents' && (
            <RecentsView
              logs={displayCallLogs}
              contacts={contacts}
              onCall={startCall}
              onMessage={handleNavigateToMessage}
              onDeleteLog={(id) => {
                if (id.startsWith('srv-')) {
                  setServerCalls((prev) => prev.filter((c) => `srv-${c.id}` !== id));
                  return;
                }
                setCallLogs((prev) => prev.filter((item) => item.id !== id));
              }}
              onClearAllLogs={() => {
                setCallLogs([]);
                setServerCalls([]);
              }}
              onAddContactFromNumber={(phone) => {
                setPrefillContactNumber(phone);
                setActiveTab('contacts');
              }}
              searchFocusToken={searchFocusToken}
            />
          )}

          {activeTab === 'messages' && (
            <MessagesView
              threads={threads}
              contacts={contacts}
              activeThreadId={activeThreadId}
              onSelectThread={handleSelectThread}
              onSendMessage={handleSendMessage}
              onSelectSim={handleSelectThreadSim}
              sims={device?.sims || []}
              onTogglePin={(id) => {
                setThreads((prev) =>
                  prev.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)),
                );
                api
                  .togglePin(id)
                  .then(async (snapshot) => setThreads(await decodeThreads(snapshot.threads)))
                  .catch(() => showToast('Could not update the pin'));
              }}
              onDeleteThread={(id) => {
                setThreads((prev) => prev.filter((t) => t.id !== id));
                if (activeThreadId === id) setActiveThreadId(null);
                api
                  .deleteThread(id)
                  .then(async (snapshot) => setThreads(await decodeThreads(snapshot.threads)))
                  .catch(() => showToast('Could not delete the conversation'));
              }}
              onStartNewThread={openOrCreateThread}
              onCall={startCall}
              typingThreadIds={typingThreadIds}
              newMessageToken={newMessageToken}
            />
          )}

          {activeTab === 'contacts' && (
            <ContactsView
              contacts={contacts}
              selectedContactId={selectedContactId}
              onSelectContact={setSelectedContactId}
              onCall={startCall}
              onMessage={handleNavigateToMessage}
              onUpdateContact={(id, patch) =>
                setContacts((prev) =>
                  prev.map((c) => (c.id === id ? { ...c, ...patch } : c)),
                )
              }
              onAddContact={(newContact) => {
                const id = `c-${Date.now()}`;
                setContacts((prev) => [...prev, { ...newContact, id }]);
                return id;
              }}
              prefillNumber={prefillContactNumber}
              onClearPrefill={() => setPrefillContactNumber(null)}
              addModalToken={addContactToken}
              searchFocusToken={searchFocusToken}
            />
          )}

          {activeTab === 'keypad' && (
            <KeypadView
              contacts={contacts}
              defaultRouteMode={globalRouteMode}
              onCall={startCall}
              onMessage={handleNavigateToMessage}
              onAddToContacts={(phone) => {
                setPrefillContactNumber(phone);
                setActiveTab('contacts');
              }}
            />
          )}
        </main>
      </div>

      {/* Floating iOS 27 Liquid Glass Bottom Capsule + Circular Action Orb */}
      <MobileBottomTabBar
        activeTab={activeTab}
        onSelectTab={setActiveTab}
        missedCount={missedCount}
        unreadMessagesCount={unreadMessagesCount}
        onFloatingAction={handleMobileFloatingAction}
      />

      {/* Phone pairing sheet */}
      {pairingOpen && (
        <PairingSheet
          deviceName={device?.name}
          deviceId={device?.id}
          deviceModel={device?.model || null}
          localUrls={device?.localUrls || []}
          sims={device?.sims || []}
          audioChecks={audioChecks}
          e2eFingerprint={e2eFingerprint}
          onPairAgain={() =>
            void closeSession('Ready for a new phone. Enter the fresh 6-digit code shown there.')
          }
          onUnpair={() =>
            void closeSession('Unpaired. Enter the 6-digit code on your phone to pair again.')
          }
          onClose={() => setPairingOpen(false)}
        />
      )}

      {/* Incoming Call Overlay */}
      {incomingCall && (
        <IncomingCallOverlay
          incoming={incomingCall}
          onAccept={acceptIncomingCall}
          onDecline={declineIncomingCall}
          onToggleExpand={() =>
            setIncomingCall((prev) => (prev ? { ...prev, expanded: !prev.expanded } : null))
          }
          onRemind={() => {
            const callerName = incomingCall.name;
            declineIncomingCall();
            showToast(`Reminder set to call ${callerName} in 1 hour`);
          }}
          onQuickMessage={handleQuickMessageFromCall}
        />
      )}

      {/* Active Call Overlay */}
      {activeCall && (
        <ActiveCallOverlay
          call={activeCall}
          contacts={contacts}
          lineLabel={activeCallLineLabel}
          onEndCall={endActiveCall}
          onUpdateCall={(patch) => {
            if (typeof patch.muted === 'boolean') callAudioRef.current?.setMuted(patch.muted);
            setActiveCall((prev) => (prev ? { ...prev, ...patch } : null));
          }}
          onAddParticipantToast={(name) => showToast(`Added ${name} to conference`)}
        />
      )}

      {/* Liquid Glass Toast Banner */}
      {toastMessage && (
        <div
          role="status"
          className="fixed bottom-24 md:bottom-6 left-1/2 -translate-x-1/2 z-[60] px-5 py-2.5 rounded-full bg-[#1C1C1E]/90 dark:bg-white/90 backdrop-blur-xl text-white dark:text-[#1C1C1E] text-[13px] font-medium shadow-xl whitespace-nowrap"
        >
          {toastMessage}
        </div>
      )}
    </div>
  );
}
