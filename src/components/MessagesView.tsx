import { useState, useRef, useEffect } from 'react';
import {
  Search,
  SquarePen,
  Phone,
  Video,
  ChevronLeft,
  Plus,
  ArrowUp,
  Pin,
  Trash2,
  MapPin,
  Image as ImageIcon,
  Mic,
  X,
  CheckCheck,
  Check,
  Clock,
  AlertCircle,
} from 'lucide-react';
import type { Contact, MessageAttachment, MessageThread, RouteMode } from '../types';
import type { DeviceSim } from '../api';
import { sortAndFilterThreads } from '../utils/phoneLogic';
import { Avatar } from './Avatar';

interface MessagesViewProps {
  threads: MessageThread[];
  contacts: Contact[];
  activeThreadId: string | null;
  onSelectThread: (threadId: string) => void;
  onSendMessage: (
    threadId: string,
    text: string,
    attachment?: MessageAttachment,
    sim?: string,
  ) => void;
  onTogglePin: (threadId: string) => void;
  onDeleteThread: (threadId: string) => void;
  onStartNewThread: (name: string, phone: string, contactId?: string) => string;
  onCall: (params: {
    contactId?: string;
    name: string;
    phone: string;
    routeMode: RouteMode;
    callKind?: 'audio' | 'video';
    sim?: string;
  }) => void;
  sims?: DeviceSim[];
  onSelectSim?: (threadId: string, sim: string) => void;
  typingThreadIds: Record<string, boolean>;
  newMessageToken?: number;
}

export function MessagesView({
  threads,
  contacts,
  activeThreadId,
  onSelectThread,
  onSendMessage,
  onTogglePin,
  onDeleteThread,
  onStartNewThread,
  onCall,
  sims = [],
  onSelectSim,
  typingThreadIds,
  newMessageToken,
}: MessagesViewProps) {
  const [query, setQuery] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [mobileChatOpen, setMobileChatOpen] = useState(false);
  const [draft, setDraft] = useState('');
  const [showAttachmentBar, setShowAttachmentBar] = useState(false);
  const [pendingAttachment, setPendingAttachment] = useState<MessageAttachment | undefined>();
  const [newMessageOpen, setNewMessageOpen] = useState(false);
  const [recipientQuery, setRecipientQuery] = useState('');

  const bottomRef = useRef<HTMLDivElement | null>(null);

  useEffect(() => {
    if (newMessageToken && newMessageToken > 0) {
      setNewMessageOpen(true);
    }
  }, [newMessageToken]);

  const { pinned, regular } = sortAndFilterThreads(threads, query);
  const activeThread =
    threads.find((t) => t.id === activeThreadId) ?? pinned[0] ?? regular[0] ?? null;

  const findContact = (thread: MessageThread) =>
    contacts.find((c) => c.id === thread.contactId || c.phone === thread.phone);

  const activeContact = activeThread ? findContact(activeThread) : undefined;
  const isTyping = activeThread ? Boolean(typingThreadIds[activeThread.id]) : false;

  const simLabel = (id?: string) => {
    const sim = sims.find((item) => item.id === id);
    if (!sim) return null;
    const slot = typeof sim.slot === 'number' ? `SIM ${sim.slot + 1}` : `SIM ${sim.id}`;
    return sim.name ? `${slot} · ${sim.name}` : slot;
  };
  const activeSim = activeThread ? activeThread.sim || sims[0]?.id : undefined;
  const activeSimLabel = simLabel(activeSim);

  useEffect(() => {
    bottomRef.current?.scrollIntoView({ behavior: 'smooth' });
  }, [activeThread?.id, activeThread?.messages.length, isTyping]);

  const handleOpenThread = (id: string) => {
    onSelectThread(id);
    setMobileChatOpen(true);
  };

  const handleSubmit = (e: React.FormEvent) => {
    e.preventDefault();
    if (!activeThread) return;
    if (!draft.trim() && !pendingAttachment) return;
    onSendMessage(activeThread.id, draft.trim(), pendingAttachment, activeSim);
    setDraft('');
    setPendingAttachment(undefined);
    setShowAttachmentBar(false);
  };

  const filteredRecipients = contacts.filter(
    (c) =>
      c.name.toLowerCase().includes(recipientQuery.toLowerCase()) ||
      c.phone.includes(recipientQuery),
  );

  return (
    <div className="flex h-full w-full overflow-hidden relative lg:p-3 lg:pl-1.5 lg:gap-3">
      {/* Left Thread List */}
      <section
        aria-label="Message threads"
        className={`relative flex flex-col w-full lg:w-[375px] xl:w-[405px] shrink-0 h-full bg-white/90 dark:bg-[#161618]/90 lg:rounded-[30px] lg:border border-black/[0.06] dark:border-white/[0.1] overflow-hidden ${
          mobileChatOpen ? 'hidden lg:flex' : 'flex'
        }`}
      >
        {/* Floating Liquid Glass Top Controls */}
        <div className="absolute top-0 left-0 right-0 z-20 px-4 pt-3 pb-2 flex items-center justify-between pointer-events-none">
          <button
            type="button"
            onClick={() => setEditMode((v) => !v)}
            className="pointer-events-auto liquid-glass-orb min-h-[42px] px-4 rounded-full text-[14px] font-semibold text-[#007AFF] dark:text-[#0A84FF] active:scale-95 whitespace-nowrap"
          >
            {editMode ? 'Done' : 'Edit'}
          </button>

          <div className="pointer-events-auto liquid-glass px-5 h-[42px] rounded-full flex items-center">
            <h1 className="font-display text-[15px] font-bold text-[#1C1C1E] dark:text-[#F2F2F7]">
              Messages
            </h1>
          </div>

          <button
            type="button"
            onClick={() => setNewMessageOpen(true)}
            aria-label="New message"
            className="pointer-events-auto liquid-glass-orb w-[42px] h-[42px] rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] active:scale-95"
          >
            <SquarePen className="w-[18px] h-[18px]" />
          </button>
        </div>

        <div className="flex-1 overflow-y-auto ios-scroll pt-[66px] pb-28 md:pb-6">
          {/* Search Capsule */}
          <div className="px-4 pb-3">
            <div className="relative">
              <Search
                className="w-4 h-4 text-[#8E8E93] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search messages or contacts"
                aria-label="Search message threads"
                className="w-full h-11 pl-10 pr-4 rounded-full bg-black/[0.045] dark:bg-white/[0.07] border border-black/[0.04] dark:border-white/[0.08] text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] placeholder:text-[#8E8E93] focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
              />
            </div>
          </div>

          {/* Pinned Circular Orbs Strip */}
          {pinned.length > 0 && (
            <div className="px-4 py-3 border-b border-black/[0.05] dark:border-white/[0.07]">
              <div className="text-[12px] font-semibold text-[#8E8E93] mb-2.5">
                Pinned
              </div>
              <div className="grid grid-cols-3 gap-3">
                {pinned.map((thread) => {
                  const contact = findContact(thread);
                  const isSelected = activeThread?.id === thread.id;
                  return (
                    <button
                      key={thread.id}
                      type="button"
                      onClick={() => handleOpenThread(thread.id)}
                      className={`relative flex flex-col items-center p-2 rounded-[24px] transition-all ${
                        isSelected
                          ? 'liquid-glass-lens'
                          : 'hover:bg-black/[0.03] dark:hover:bg-white/[0.05]'
                      }`}
                    >
                      <div className="relative">
                        <Avatar
                          name={thread.name}
                          avatarUrl={contact?.avatarUrl}
                          color={contact?.avatarColor}
                          size="lg"
                        />
                        {thread.unreadCount > 0 && (
                          <span className="absolute -top-0.5 -right-0.5 w-3.5 h-3.5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] ring-2 ring-white dark:ring-[#1C1C1E]" />
                        )}
                      </div>
                      <span className="text-[12px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] truncate max-w-full mt-1.5">
                        {thread.name.split(' ')[0]}
                      </span>
                    </button>
                  );
                })}
              </div>
            </div>
          )}

          {/* Regular Threads */}
          {pinned.length === 0 && regular.length === 0 ? (
            <div className="py-16 px-6 text-center space-y-2">
              <p className="text-[16px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
                No matching conversations
              </p>
              <p className="text-[14px] text-[#8E8E93]">
                Start a new message or clear your search filter.
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-black/[0.05] dark:divide-white/[0.07] px-2">
              {[...regular, ...(query ? pinned : [])]
                .filter((t, idx, arr) => arr.findIndex((x) => x.id === t.id) === idx)
                .map((thread) => {
                  const contact = findContact(thread);
                  const lastMsg = thread.messages[thread.messages.length - 1];
                  const isSelected = activeThread?.id === thread.id;
                  const threadTyping = Boolean(typingThreadIds[thread.id]);

                  return (
                    <li
                      key={thread.id}
                      className={`flex items-center gap-1 px-2 py-1 rounded-2xl transition-colors ${
                        isSelected
                          ? 'lg:bg-[#007AFF]/[0.09] lg:dark:bg-[#0A84FF]/[0.16]'
                          : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.03]'
                      }`}
                    >
                      {editMode && (
                        <div className="flex items-center gap-1">
                          <button
                            type="button"
                            onClick={() => onTogglePin(thread.id)}
                            aria-label={`${thread.pinned ? 'Unpin' : 'Pin'} ${thread.name}`}
                            className="liquid-glass-orb w-9 h-9 rounded-full flex items-center justify-center text-[#FF9500]"
                          >
                            <Pin className="w-4 h-4" />
                          </button>
                          <button
                            type="button"
                            onClick={() => onDeleteThread(thread.id)}
                            aria-label={`Delete conversation with ${thread.name}`}
                            className="liquid-glass-orb w-9 h-9 rounded-full flex items-center justify-center text-[#FF3B30]"
                          >
                            <Trash2 className="w-4 h-4" />
                          </button>
                        </div>
                      )}

                      <button
                        type="button"
                        onClick={() => handleOpenThread(thread.id)}
                        className="flex-1 min-w-0 min-h-[68px] px-2 py-2.5 flex items-center gap-3 text-left rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
                      >
                        <div className="w-2.5 flex items-center justify-center shrink-0">
                          {thread.unreadCount > 0 && (
                            <span
                              aria-label="Unread messages"
                              className="w-2.5 h-2.5 rounded-full bg-[#007AFF] dark:bg-[#0A84FF]"
                            />
                          )}
                        </div>
                        <Avatar
                          name={thread.name}
                          avatarUrl={contact?.avatarUrl}
                          color={contact?.avatarColor}
                          size="md"
                        />
                        <div className="min-w-0 flex-1">
                          <div className="flex items-baseline justify-between gap-2">
                            <span className="text-[15px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] truncate">
                              {thread.name}
                            </span>
                            <span className="text-[12px] text-[#8E8E93] tabular-nums shrink-0">
                              {thread.lastTimestamp}
                            </span>
                          </div>
                          <p className="text-[13px] text-[#636366] dark:text-[#AEAEB2] line-clamp-2 mt-0.5 leading-snug">
                            {threadTyping ? (
                              <span className="text-[#007AFF] dark:text-[#0A84FF] font-medium">
                                Typing…
                              </span>
                            ) : lastMsg ? (
                              <>
                                {lastMsg.sender === 'me' ? 'You: ' : ''}
                                {lastMsg.text ||
                                  (lastMsg.attachment?.type === 'photo'
                                    ? 'Sent a photo'
                                    : lastMsg.attachment?.type === 'location'
                                      ? 'Shared a location'
                                      : 'Voice message')}
                              </>
                            ) : (
                              'No messages yet'
                            )}
                          </p>
                        </div>
                      </button>
                    </li>
                  );
                })}
            </ul>
          )}
        </div>
      </section>

      {/* Right Conversation Pane */}
      <section
        aria-label="Active conversation"
        className={`relative flex-1 flex flex-col h-full bg-[#F2F2F7]/75 dark:bg-[#0B0B0E]/85 lg:rounded-[30px] lg:border border-black/[0.05] dark:border-white/[0.08] overflow-hidden ${
          mobileChatOpen ? 'flex' : 'hidden lg:flex'
        }`}
      >
        {activeThread ? (
          <>
            {/* Floating iOS 27 Liquid Glass Conversation Header */}
            <header className="absolute top-0 left-0 right-0 z-20 px-4 pt-3 pb-2 flex items-center justify-between gap-2 pointer-events-none">
              <div className="flex items-center gap-2 min-w-0">
                <button
                  type="button"
                  onClick={() => setMobileChatOpen(false)}
                  aria-label="Back to messages list"
                  className="pointer-events-auto lg:hidden liquid-glass-orb w-11 h-11 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] shrink-0"
                >
                  <ChevronLeft className="w-6 h-6" />
                </button>

                <div className="pointer-events-auto liquid-glass rounded-full pl-2 pr-4 py-1.5 flex items-center gap-2.5 min-w-0">
                  <Avatar
                    name={activeThread.name}
                    avatarUrl={activeContact?.avatarUrl}
                    color={activeContact?.avatarColor}
                    size="xs"
                  />
                  <div className="min-w-0">
                    <h2 className="font-display text-[14.5px] font-bold text-[#1C1C1E] dark:text-[#F2F2F7] truncate leading-tight">
                      {activeThread.name}
                    </h2>
                    <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2] truncate">
                      {activeThread.routeMode === 'server-routed'
                        ? 'Server-Routed · Encrypted'
                        : 'Carrier SMS'}
                      {activeSimLabel ? ` · ${activeSimLabel}` : ''}
                    </p>
                  </div>
                </div>
              </div>

              {/* Circular Call & Video Glass Orbs */}
              <div className="pointer-events-auto flex items-center gap-2 shrink-0">
                <button
                  type="button"
                  onClick={() =>
                    onCall({
                      contactId: activeThread.contactId,
                      name: activeThread.name,
                      phone: activeThread.phone,
                      routeMode: activeThread.routeMode,
                      callKind: 'audio',
                      sim: activeSim,
                    })
                  }
                  aria-label={`Audio call ${activeThread.name}`}
                  className="liquid-glass-orb w-11 h-11 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] hover:scale-105 active:scale-95"
                >
                  <Phone className="w-[18px] h-[18px]" />
                </button>
                <button
                  type="button"
                  onClick={() =>
                    onCall({
                      contactId: activeThread.contactId,
                      name: activeThread.name,
                      phone: activeThread.phone,
                      routeMode: 'server-routed',
                      callKind: 'video',
                      sim: activeSim,
                    })
                  }
                  aria-label={`Video call ${activeThread.name}`}
                  className="liquid-glass-orb w-11 h-11 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] hover:scale-105 active:scale-95"
                >
                  <Video className="w-[19px] h-[19px]" />
                </button>
              </div>
            </header>

            {/* Message Stream (scrolls underneath floating header & floating composer) */}
            <div className="flex-1 overflow-y-auto ios-scroll px-4 sm:px-6 pt-20 pb-40 md:pb-24 space-y-3">
              <div className="text-center text-[12px] text-[#8E8E93] pb-2">
                {activeThread.routeMode === 'server-routed'
                  ? 'Relay Server-Routed Messaging'
                  : 'Text Message · SMS'}
              </div>

              {activeThread.messages.map((msg, idx) => {
                const isMe = msg.sender === 'me';
                const isLastMe =
                  isMe &&
                  idx ===
                    activeThread.messages.map((m) => m.sender).lastIndexOf('me');

                return (
                  <div
                    key={msg.id}
                    className={`flex flex-col ${isMe ? 'items-end' : 'items-start'}`}
                  >
                    {msg.attachment && (
                      <div
                        className={`mb-1.5 max-w-[280px] rounded-[22px] p-3 border ${
                          isMe
                            ? 'bg-[#007AFF]/10 dark:bg-[#0A84FF]/20 border-[#007AFF]/20'
                            : 'bg-white dark:bg-[#2C2C2E] border-black/[0.06] dark:border-white/[0.08]'
                        }`}
                      >
                        <div className="flex items-center gap-2.5">
                          <div className="w-9 h-9 rounded-full bg-[#007AFF]/15 dark:bg-[#0A84FF]/25 flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] shrink-0">
                            {msg.attachment.type === 'photo' ? (
                              <ImageIcon className="w-4 h-4" />
                            ) : msg.attachment.type === 'location' ? (
                              <MapPin className="w-4 h-4" />
                            ) : (
                              <Mic className="w-4 h-4" />
                            )}
                          </div>
                          <div className="min-w-0">
                            <div className="text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] truncate">
                              {msg.attachment.type === 'voice'
                                ? 'Voice Note'
                                : msg.attachment.title}
                            </div>
                            <div className="text-[12px] text-[#636366] dark:text-[#AEAEB2] truncate">
                              {msg.attachment.type === 'voice'
                                ? `Duration ${msg.attachment.duration}`
                                : msg.attachment.subtitle}
                            </div>
                          </div>
                        </div>
                      </div>
                    )}

                    {msg.text && (
                      <div
                        className={`max-w-[78%] sm:max-w-[65%] px-4 py-2.5 text-[15px] leading-[1.42] ${
                          isMe
                            ? 'bg-[#007AFF] dark:bg-[#0A84FF] text-white rounded-[22px] rounded-br-[8px] shadow-sm'
                            : 'bg-white dark:bg-[#2C2C2E] text-[#1C1C1E] dark:text-[#F2F2F7] rounded-[22px] rounded-bl-[8px] border border-black/[0.05] dark:border-white/[0.06]'
                        }`}
                      >
                        {msg.text}
                      </div>
                    )}

                    <div className="flex items-center gap-1.5 mt-1 px-1 text-[11px] text-[#8E8E93] tabular-nums">
                      <span>{msg.timestamp}</span>
                      {isLastMe && msg.status && (
                        <>
                          <span aria-hidden="true">·</span>
                          <span
                            title={msg.error || undefined}
                            className={`inline-flex items-center gap-0.5 font-medium ${
                              msg.status === 'Failed'
                                ? 'text-[#FF3B30]'
                                : 'text-[#636366] dark:text-[#AEAEB2]'
                            }`}
                          >
                            {msg.status === 'Failed' ? (
                              <AlertCircle className="w-3 h-3 text-[#FF3B30]" aria-hidden="true" />
                            ) : msg.status === 'Sending' ? (
                              <Clock className="w-3 h-3 text-[#8E8E93]" aria-hidden="true" />
                            ) : msg.status === 'Delivered' || msg.status === 'Read' ? (
                              <CheckCheck
                                className="w-3 h-3 text-[#007AFF] dark:text-[#0A84FF]"
                                aria-hidden="true"
                              />
                            ) : (
                              <Check
                                className="w-3 h-3 text-[#007AFF] dark:text-[#0A84FF]"
                                aria-hidden="true"
                              />
                            )}
                            {msg.status}
                          </span>
                        </>
                      )}
                    </div>
                  </div>
                );
              })}

              {isTyping && (
                <div className="flex items-start">
                  <div
                    aria-label={`${activeThread.name} is typing`}
                    className="px-4 py-3 rounded-[22px] rounded-bl-[8px] bg-white dark:bg-[#2C2C2E] border border-black/[0.05] dark:border-white/[0.06] flex items-center gap-1.5"
                  >
                    <span className="w-2 h-2 rounded-full bg-[#8E8E93] typing-dot" />
                    <span className="w-2 h-2 rounded-full bg-[#8E8E93] typing-dot" />
                    <span className="w-2 h-2 rounded-full bg-[#8E8E93] typing-dot" />
                  </div>
                </div>
              )}

              <div ref={bottomRef} />
            </div>

            {/* Floating Liquid Glass Composer & Circular Attachment Menu */}
            <div className="absolute bottom-[78px] md:bottom-3 left-3 right-3 z-20 space-y-2 pointer-events-none">
              {showAttachmentBar && (
                <div className="pointer-events-auto liquid-glass inline-flex items-center gap-2 p-1.5 rounded-full">
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAttachment({
                        type: 'photo',
                        title: 'Studio_Snapshot.jpg',
                        subtitle: '1.8 MB · Photo',
                      })
                    }
                    className="liquid-glass-orb h-10 px-3.5 rounded-full text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center gap-2 whitespace-nowrap"
                  >
                    <ImageIcon className="w-4 h-4 text-[#007AFF]" />
                    <span>Photo</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAttachment({
                        type: 'location',
                        title: 'Current Location',
                        subtitle: '535 Mission St, San Francisco',
                      })
                    }
                    className="liquid-glass-orb h-10 px-3.5 rounded-full text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center gap-2 whitespace-nowrap"
                  >
                    <MapPin className="w-4 h-4 text-[#34C759]" />
                    <span>Location</span>
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      setPendingAttachment({
                        type: 'voice',
                        duration: '0:14',
                      })
                    }
                    className="liquid-glass-orb h-10 px-3.5 rounded-full text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center gap-2 whitespace-nowrap"
                  >
                    <Mic className="w-4 h-4 text-[#FF3B30]" />
                    <span>Voice</span>
                  </button>
                </div>
              )}

              {pendingAttachment && (
                <div className="pointer-events-auto liquid-glass inline-flex items-center gap-3 px-4 py-2 rounded-full text-[13px]">
                  <span className="font-semibold text-[#007AFF] dark:text-[#0A84FF] truncate">
                    Attached:{' '}
                    {pendingAttachment.type === 'voice'
                      ? `Voice Note (${pendingAttachment.duration})`
                      : pendingAttachment.title}
                  </span>
                  <button
                    type="button"
                    onClick={() => setPendingAttachment(undefined)}
                    aria-label="Remove attachment"
                    className="w-6 h-6 rounded-full bg-black/10 dark:bg-white/15 flex items-center justify-center"
                  >
                    <X className="w-3.5 h-3.5" />
                  </button>
                </div>
              )}

              {sims.length > 1 && activeThread && (
                <div className="pointer-events-auto flex justify-end">
                  <label className="liquid-glass inline-flex items-center gap-2 px-3.5 h-10 rounded-full text-[12.5px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
                    <span className="text-[#636366] dark:text-[#AEAEB2]">Line</span>
                    <select
                      aria-label="SIM for this conversation"
                      value={activeSim || ''}
                      onChange={(e) => onSelectSim?.(activeThread.id, e.target.value)}
                      className="bg-transparent text-[#007AFF] dark:text-[#0A84FF] font-semibold focus:outline-none"
                    >
                      {sims.map((sim) => (
                        <option key={sim.id} value={sim.id}>
                          {simLabel(sim.id) || `SIM ${sim.id}`}
                        </option>
                      ))}
                    </select>
                  </label>
                </div>
              )}

              <form onSubmit={handleSubmit} className="flex items-center gap-2 pointer-events-auto">
                <button
                  type="button"
                  onClick={() => setShowAttachmentBar((v) => !v)}
                  aria-label="Toggle attachments"
                  aria-expanded={showAttachmentBar}
                  className={`w-12 h-12 rounded-full flex items-center justify-center transition-all shrink-0 ${
                    showAttachmentBar
                      ? 'bg-[#007AFF] text-white shadow-lg shadow-[#007AFF]/25'
                      : 'liquid-glass-orb text-[#1C1C1E] dark:text-[#F2F2F7]'
                  }`}
                >
                  <Plus className={`w-5 h-5 transition-transform ${showAttachmentBar ? 'rotate-45' : ''}`} />
                </button>

                <div className="liquid-glass flex-1 h-12 rounded-full flex items-center pl-4 pr-1.5 gap-2">
                  <input
                    type="text"
                    value={draft}
                    onChange={(e) => setDraft(e.target.value)}
                    placeholder="Relay Message"
                    aria-label="Message text"
                    className="flex-1 bg-transparent text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] placeholder:text-[#8E8E93] focus:outline-none"
                  />

                  <button
                    type="submit"
                    disabled={!draft.trim() && !pendingAttachment}
                    aria-label="Send message"
                    className="w-9 h-9 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-white flex items-center justify-center disabled:opacity-35 hover:opacity-90 active:scale-95 transition-all shrink-0 shadow-sm"
                  >
                    <ArrowUp className="w-4 h-4 stroke-[2.5]" />
                  </button>
                </div>
              </form>
            </div>
          </>
        ) : (
          <div className="flex-1 flex flex-col items-center justify-center p-8 text-center space-y-3">
            <p className="text-[16px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
              No conversation selected
            </p>
            <button
              type="button"
              onClick={() => setNewMessageOpen(true)}
              className="liquid-glass-orb px-5 py-2.5 rounded-full text-[#007AFF] dark:text-[#0A84FF] text-[14px] font-semibold"
            >
              New Message
            </button>
          </div>
        )}
      </section>

      {/* New Message Liquid Glass Sheet */}
      {newMessageOpen && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="New message"
          className="fixed inset-0 z-50 bg-black/35 backdrop-blur-md flex items-center justify-center p-4"
        >
          <div className="liquid-glass w-full max-w-md rounded-[32px] overflow-hidden">
            <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.1] flex items-center justify-between">
              <h2 className="font-display text-lg font-bold text-[#1C1C1E] dark:text-[#F2F2F7]">
                New Message
              </h2>
              <button
                type="button"
                onClick={() => setNewMessageOpen(false)}
                className="liquid-glass-orb min-h-[38px] px-4 rounded-full text-[14px] font-semibold text-[#007AFF] dark:text-[#0A84FF]"
              >
                Cancel
              </button>
            </div>

            <div className="p-4 space-y-3">
              <input
                type="text"
                value={recipientQuery}
                onChange={(e) => setRecipientQuery(e.target.value)}
                placeholder="Type a name or phone number..."
                aria-label="Recipient name or phone number"
                className="w-full h-11 px-4 rounded-full bg-black/[0.05] dark:bg-white/[0.08] text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
              />

              {recipientQuery.trim() && (
                <button
                  type="button"
                  onClick={() => {
                    const id = onStartNewThread(recipientQuery.trim(), recipientQuery.trim());
                    setNewMessageOpen(false);
                    setRecipientQuery('');
                    handleOpenThread(id);
                  }}
                  className="w-full min-h-[44px] px-4 rounded-full bg-[#007AFF]/12 dark:bg-[#0A84FF]/20 text-[#007AFF] dark:text-[#0A84FF] text-[14px] font-semibold text-left"
                >
                  Message &ldquo;{recipientQuery.trim()}&rdquo;
                </button>
              )}

              <ul className="max-h-64 overflow-y-auto ios-scroll divide-y divide-black/[0.05] dark:divide-white/[0.08]">
                {filteredRecipients.map((c) => (
                  <li key={c.id}>
                    <button
                      type="button"
                      onClick={() => {
                        const id = onStartNewThread(c.name, c.phone, c.id);
                        setNewMessageOpen(false);
                        setRecipientQuery('');
                        handleOpenThread(id);
                      }}
                      className="w-full min-h-[54px] px-2.5 py-2 flex items-center gap-3 text-left hover:bg-black/[0.04] dark:hover:bg-white/[0.06] rounded-2xl"
                    >
                      <Avatar
                        name={c.name}
                        avatarUrl={c.avatarUrl}
                        color={c.avatarColor}
                        size="sm"
                      />
                      <div className="min-w-0">
                        <div className="text-[15px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] truncate">
                          {c.name}
                        </div>
                        <div className="text-[13px] text-[#636366] dark:text-[#AEAEB2] tabular-nums">
                          {c.phone}
                        </div>
                      </div>
                    </button>
                  </li>
                ))}
              </ul>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
