import { useState, useEffect, useRef } from 'react';
import { PhoneIncoming, Sun, Moon, Wifi, Radio } from 'lucide-react';
import type {
  ActiveCallState,
  AppTab,
  CallLogItem,
  Contact,
  IncomingCallState,
  MessageAttachment,
  MessageThread,
  RouteMode,
} from './types';
import {
  INITIAL_CALL_LOGS,
  INITIAL_CONTACTS,
  INITIAL_THREADS,
} from './data/mockData';
import { findContactByPhone } from './utils/phoneLogic';
import { DesktopSidebar, MobileBottomTabBar } from './components/Navigation';
import { RecentsView } from './components/RecentsView';
import { MessagesView } from './components/MessagesView';
import { ContactsView } from './components/ContactsView';
import { KeypadView } from './components/KeypadView';
import { ActiveCallOverlay, IncomingCallOverlay } from './components/CallOverlays';

export default function App() {
  const [darkMode, setDarkMode] = useState(false);
  const [activeTab, setActiveTab] = useState<AppTab>('recents');
  const [globalRouteMode, setGlobalRouteMode] = useState<RouteMode>('server-routed');

  const [contacts, setContacts] = useState<Contact[]>(INITIAL_CONTACTS);
  const [callLogs, setCallLogs] = useState<CallLogItem[]>(INITIAL_CALL_LOGS);
  const [threads, setThreads] = useState<MessageThread[]>(INITIAL_THREADS);

  const [activeThreadId, setActiveThreadId] = useState<string | null>(
    INITIAL_THREADS[0]?.id ?? null,
  );
  const [selectedContactId, setSelectedContactId] = useState<string | null>(
    INITIAL_CONTACTS[0]?.id ?? null,
  );
  const [prefillContactNumber, setPrefillContactNumber] = useState<string | null>(null);

  const [searchFocusToken, setSearchFocusToken] = useState(0);
  const [newMessageToken, setNewMessageToken] = useState(0);
  const [addContactToken, setAddContactToken] = useState(0);

  const [activeCall, setActiveCall] = useState<ActiveCallState | null>(null);
  const [incomingCall, setIncomingCall] = useState<IncomingCallState | null>(null);
  const [typingThreadIds, setTypingThreadIds] = useState<Record<string, boolean>>({});
  const [toastMessage, setToastMessage] = useState<string | null>(null);

  const timeoutsRef = useRef<number[]>([]);

  useEffect(() => {
    document.documentElement.classList.toggle('dark', darkMode);
  }, [darkMode]);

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

  const missedCount = callLogs.filter((l) => l.direction === 'missed').length;
  const unreadMessagesCount = threads.reduce((acc, t) => acc + t.unreadCount, 0);

  const startCall = ({
    contactId,
    name,
    phone,
    routeMode,
    callKind = 'audio',
  }: {
    contactId?: string;
    name: string;
    phone: string;
    routeMode: RouteMode;
    callKind?: 'audio' | 'video';
  }) => {
    const contact =
      contacts.find((c) => c.id === contactId) ?? findContactByPhone(contacts, phone);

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
      audioRoute: routeMode === 'server-routed' ? 'Server Bridge' : 'iPhone',
    });
  };

  const endActiveCall = (durationSec: number) => {
    if (!activeCall) return;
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

  const triggerIncomingDemoCall = () => {
    const caller = contacts[0] ?? INITIAL_CONTACTS[0];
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
    startCall({
      contactId: incomingCall.contactId,
      name: incomingCall.name,
      phone: incomingCall.phone,
      routeMode: incomingCall.routeMode,
      callKind: incomingCall.callKind,
    });
  };

  const declineIncomingCall = () => {
    if (!incomingCall) return;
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
  };

  const handleSendMessage = (
    threadId: string,
    text: string,
    attachment?: MessageAttachment,
  ) => {
    const msgId = `m-${Date.now()}`;
    const nowLabel = new Date().toLocaleTimeString([], {
      hour: 'numeric',
      minute: '2-digit',
    });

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
                  status: t.routeMode === 'server-routed' ? 'Server-Routed' : 'Delivered',
                  attachment,
                },
              ],
            }
          : t,
      ),
    );

    const t1 = window.setTimeout(() => {
      setTypingThreadIds((curr) => ({ ...curr, [threadId]: true }));
    }, 550);

    const t2 = window.setTimeout(() => {
      setTypingThreadIds((curr) => ({ ...curr, [threadId]: false }));
      const replyTime = new Date().toLocaleTimeString([], {
        hour: 'numeric',
        minute: '2-digit',
      });
      setThreads((prev) =>
        prev.map((t) =>
          t.id === threadId
            ? {
                ...t,
                lastTimestamp: replyTime,
                messages: [
                  ...t.messages.map((m) =>
                    m.id === msgId ? { ...m, status: 'Read' as const } : m,
                  ),
                  {
                    id: `m-reply-${Date.now()}`,
                    sender: 'them',
                    text: 'Got it — sounds good! Talk shortly.',
                    timestamp: replyTime,
                  },
                ],
              }
            : t,
        ),
      );
    }, 1800);

    timeoutsRef.current.push(t1, t2);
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
              <span>{globalRouteMode === 'server-routed' ? 'Server HD' : 'Carrier'}</span>
            </button>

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
              logs={callLogs}
              contacts={contacts}
              onCall={startCall}
              onMessage={handleNavigateToMessage}
              onDeleteLog={(id) =>
                setCallLogs((prev) => prev.filter((item) => item.id !== id))
              }
              onClearAllLogs={() => setCallLogs([])}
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
              onTogglePin={(id) =>
                setThreads((prev) =>
                  prev.map((t) => (t.id === id ? { ...t, pinned: !t.pinned } : t)),
                )
              }
              onDeleteThread={(id) => {
                setThreads((prev) => prev.filter((t) => t.id !== id));
                if (activeThreadId === id) setActiveThreadId(null);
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
          onEndCall={endActiveCall}
          onUpdateCall={(patch) =>
            setActiveCall((prev) => (prev ? { ...prev, ...patch } : null))
          }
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
