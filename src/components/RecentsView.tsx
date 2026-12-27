import { useState, useRef, useEffect } from 'react';
import {
  Phone,
  PhoneIncoming,
  PhoneMissed,
  PhoneOutgoing,
  Info,
  MessageSquare,
  Search,
  Trash2,
  Server,
  ChevronLeft,
  Video,
  UserPlus,
  X,
} from 'lucide-react';
import type { CallLogItem, Contact, RouteMode } from '../types';
import { filterCallLogs, formatShortDuration } from '../utils/phoneLogic';
import { Avatar } from './Avatar';

interface RecentsViewProps {
  logs: CallLogItem[];
  contacts: Contact[];
  onCall: (params: {
    contactId?: string;
    name: string;
    phone: string;
    routeMode: RouteMode;
    callKind?: 'audio' | 'video';
  }) => void;
  onMessage: (contactId?: string, name?: string, phone?: string) => void;
  onDeleteLog: (id: string) => void;
  onClearAllLogs: () => void;
  onAddContactFromNumber: (phone: string) => void;
  searchFocusToken?: number;
}

export function RecentsView({
  logs,
  contacts,
  onCall,
  onMessage,
  onDeleteLog,
  onClearAllLogs,
  onAddContactFromNumber,
  searchFocusToken,
}: RecentsViewProps) {
  const [filter, setFilter] = useState<'all' | 'missed'>('all');
  const [query, setQuery] = useState('');
  const [editMode, setEditMode] = useState(false);
  const [selectedLogId, setSelectedLogId] = useState<string | null>(logs[0]?.id ?? null);
  const [mobileDetailOpen, setMobileDetailOpen] = useState(false);
  const searchInputRef = useRef<HTMLInputElement | null>(null);

  useEffect(() => {
    if (searchFocusToken && searchFocusToken > 0) {
      setMobileDetailOpen(false);
      searchInputRef.current?.focus();
    }
  }, [searchFocusToken]);

  const visibleLogs = filterCallLogs(logs, filter, query);
  const selectedLog =
    logs.find((l) => l.id === selectedLogId) ?? visibleLogs[0] ?? null;

  const findContact = (log: CallLogItem) =>
    contacts.find((c) => c.id === log.contactId || c.phone === log.phone);

  const selectedContact = selectedLog ? findContact(selectedLog) : undefined;
  const relatedHistory = selectedLog
    ? logs.filter((l) => l.phone === selectedLog.phone).slice(0, 5)
    : [];

  const renderDirectionIcon = (log: CallLogItem) => {
    switch (log.direction) {
      case 'missed':
        return <PhoneMissed className="w-4 h-4 text-[#FF3B30] dark:text-[#FF453A]" aria-hidden="true" />;
      case 'outgoing':
        return <PhoneOutgoing className="w-4 h-4 text-[#8E8E93]" aria-hidden="true" />;
      case 'server-routed':
        return <Server className="w-4 h-4 text-[#007AFF] dark:text-[#0A84FF]" aria-hidden="true" />;
      default:
        return <PhoneIncoming className="w-4 h-4 text-[#34C759]" aria-hidden="true" />;
    }
  };

  const handleOpenInfo = (log: CallLogItem) => {
    setSelectedLogId(log.id);
    setMobileDetailOpen(true);
  };

  return (
    <div className="flex h-full w-full overflow-hidden gap-0 lg:p-3 lg:pl-1.5 lg:gap-3">
      {/* Left List Pane */}
      <section
        aria-label="Recent calls list"
        className={`relative flex flex-col w-full lg:w-[400px] xl:w-[430px] shrink-0 h-full bg-white/90 dark:bg-[#161618]/90 lg:rounded-[30px] lg:border border-black/[0.06] dark:border-white/[0.1] overflow-hidden ${
          mobileDetailOpen ? 'hidden lg:flex' : 'flex'
        }`}
      >
        {/* Floating iOS 27 Liquid Glass Top Controls */}
        <div className="absolute top-0 left-0 right-0 z-20 px-4 pt-3 pb-2 pointer-events-none">
          <div className="flex items-center justify-between gap-2">
            <button
              type="button"
              onClick={() => setEditMode((v) => !v)}
              className="pointer-events-auto liquid-glass-orb min-h-[42px] px-4 rounded-full text-[14px] font-semibold text-[#007AFF] dark:text-[#0A84FF] active:scale-95 whitespace-nowrap focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
            >
              {editMode ? 'Done' : 'Edit'}
            </button>

            {/* Floating Liquid Glass Segmented Capsule */}
            <div
              role="group"
              aria-label="Call log filter"
              className="pointer-events-auto liquid-glass h-[42px] p-1 rounded-full flex items-center gap-0.5"
            >
              <button
                type="button"
                onClick={() => setFilter('all')}
                className={`h-full px-4 rounded-full text-[13px] font-semibold transition-all whitespace-nowrap ${
                  filter === 'all'
                    ? 'liquid-glass-lens text-[#1C1C1E] dark:text-white'
                    : 'text-[#636366] dark:text-[#AEAEB2]'
                }`}
              >
                All
              </button>
              <button
                type="button"
                onClick={() => setFilter('missed')}
                className={`h-full px-4 rounded-full text-[13px] font-semibold transition-all whitespace-nowrap ${
                  filter === 'missed'
                    ? 'liquid-glass-lens text-[#1C1C1E] dark:text-white'
                    : 'text-[#636366] dark:text-[#AEAEB2]'
                }`}
              >
                Missed
              </button>
            </div>

            {editMode && logs.length > 0 ? (
              <button
                type="button"
                onClick={onClearAllLogs}
                className="pointer-events-auto liquid-glass-orb min-h-[42px] px-4 rounded-full text-[14px] font-semibold text-[#FF3B30] dark:text-[#FF453A] active:scale-95 whitespace-nowrap"
              >
                Clear
              </button>
            ) : (
              <div className="w-[62px]" aria-hidden="true" />
            )}
          </div>
        </div>

        {/* Scrollable Content Layer (scrolls cleanly underneath the floating glass top bar & bottom dock) */}
        <div className="flex-1 overflow-y-auto ios-scroll pt-[68px] pb-28 md:pb-6">
          <div className="px-4 pb-3 space-y-3">
            <div className="flex items-baseline justify-between">
              <h1 className="font-display text-3xl font-bold tracking-tight text-[#1C1C1E] dark:text-[#F2F2F7]">
                Recents
              </h1>
              <span className="text-[13px] text-[#8E8E93] tabular-nums">
                {visibleLogs.length} {visibleLogs.length === 1 ? 'call' : 'calls'}
              </span>
            </div>

            {/* Liquid Glass Search Capsule */}
            <div className="relative">
              <Search
                className="w-4 h-4 text-[#8E8E93] absolute left-4 top-1/2 -translate-y-1/2 pointer-events-none"
                aria-hidden="true"
              />
              <input
                ref={searchInputRef}
                type="search"
                value={query}
                onChange={(e) => setQuery(e.target.value)}
                placeholder="Search calls or numbers"
                aria-label="Search recent calls"
                className="w-full h-11 pl-10 pr-9 rounded-full bg-black/[0.045] dark:bg-white/[0.07] border border-black/[0.04] dark:border-white/[0.08] text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] placeholder:text-[#8E8E93] focus:outline-none focus:ring-2 focus:ring-[#007AFF]"
              />
              {query && (
                <button
                  type="button"
                  onClick={() => setQuery('')}
                  aria-label="Clear search"
                  className="absolute right-2.5 top-1/2 -translate-y-1/2 w-7 h-7 rounded-full flex items-center justify-center text-[#8E8E93] hover:text-[#1C1C1E] dark:hover:text-white"
                >
                  <X className="w-4 h-4" />
                </button>
              )}
            </div>
          </div>

          {visibleLogs.length === 0 ? (
            <div className="py-16 px-6 text-center space-y-2">
              <p className="text-[16px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
                No {filter === 'missed' ? 'missed ' : ''}calls
              </p>
              <p className="text-[14px] text-[#8E8E93]">
                {query
                  ? 'Try searching a different name or phone number.'
                  : 'Your recent calls and server-routed sessions appear here.'}
              </p>
            </div>
          ) : (
            <ul className="divide-y divide-black/[0.05] dark:divide-white/[0.07] px-2">
              {visibleLogs.map((log) => {
                const contact = findContact(log);
                const isSelected = selectedLog?.id === log.id;
                const isMissed = log.direction === 'missed';

                return (
                  <li
                    key={log.id}
                    className={`flex items-center gap-1.5 px-2.5 py-1.5 rounded-2xl transition-colors ${
                      isSelected
                        ? 'lg:bg-[#007AFF]/[0.09] lg:dark:bg-[#0A84FF]/[0.16]'
                        : 'hover:bg-black/[0.025] dark:hover:bg-white/[0.03]'
                    }`}
                  >
                    {editMode && (
                      <button
                        type="button"
                        onClick={() => onDeleteLog(log.id)}
                        aria-label={`Delete call with ${log.name}`}
                        className="liquid-glass-orb w-10 h-10 rounded-full flex items-center justify-center text-[#FF3B30] dark:text-[#FF453A] shrink-0"
                      >
                        <Trash2 className="w-4 h-4" />
                      </button>
                    )}

                    <button
                      type="button"
                      onClick={() => {
                        setSelectedLogId(log.id);
                        onCall({
                          contactId: log.contactId,
                          name: log.name,
                          phone: log.phone,
                          routeMode: log.routeMode,
                        });
                      }}
                      className="flex-1 min-w-0 min-h-[54px] flex items-center gap-3 text-left py-1 rounded-xl focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
                    >
                      <Avatar
                        name={log.name}
                        avatarUrl={contact?.avatarUrl}
                        color={contact?.avatarColor ?? '#8E8E93'}
                        size="sm"
                      />
                      <div className="min-w-0 flex-1">
                        <div className="flex items-center gap-1.5">
                          {renderDirectionIcon(log)}
                          <span
                            className={`text-[15.5px] font-semibold truncate ${
                              isMissed
                                ? 'text-[#FF3B30] dark:text-[#FF453A]'
                                : 'text-[#1C1C1E] dark:text-[#F2F2F7]'
                            }`}
                          >
                            {log.name}
                          </span>
                        </div>
                        <div className="text-[12.5px] sm:text-[13px] text-[#636366] dark:text-[#AEAEB2] truncate mt-0.5">
                          <span>{log.phoneLabel}</span>
                          <span aria-hidden="true"> · </span>
                          <span>{log.routeMode === 'server-routed' ? 'Server' : 'Carrier'}</span>
                          {log.durationSec > 0 && (
                            <>
                              <span aria-hidden="true"> · </span>
                              <span className="tabular-nums">
                                {formatShortDuration(log.durationSec)}
                              </span>
                            </>
                          )}
                        </div>
                      </div>
                      <span className="text-[13px] text-[#8E8E93] tabular-nums shrink-0 pl-1">
                        {log.timestamp}
                      </span>
                    </button>

                    <button
                      type="button"
                      onClick={() => handleOpenInfo(log)}
                      aria-label={`Call details for ${log.name}`}
                      className="liquid-glass-orb w-10 h-10 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] active:scale-92 shrink-0 focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
                    >
                      <Info className="w-[18px] h-[18px]" />
                    </button>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
      </section>

      {/* Right Detail Pane / Mobile Detail Sheet */}
      <section
        aria-label="Call details"
        className={`flex-1 h-full overflow-y-auto ios-scroll lg:rounded-[30px] bg-[#F2F2F7]/70 dark:bg-[#0D0D10]/80 lg:border border-black/[0.05] dark:border-white/[0.08] pb-28 md:pb-8 relative ${
          mobileDetailOpen ? 'flex flex-col' : 'hidden lg:flex lg:flex-col'
        }`}
      >
        {selectedLog ? (
          <div className="max-w-xl w-full mx-auto px-5 py-6 space-y-5">
            {mobileDetailOpen && (
              <div className="lg:hidden flex items-center justify-between">
                <button
                  type="button"
                  onClick={() => setMobileDetailOpen(false)}
                  className="liquid-glass-orb min-h-[42px] pl-3 pr-4 rounded-full flex items-center gap-1 text-[15px] font-semibold text-[#007AFF] dark:text-[#0A84FF]"
                >
                  <ChevronLeft className="w-5 h-5" />
                  <span>Recents</span>
                </button>
              </div>
            )}

            {/* Floating Liquid Glass Hero Card with Circular Action Orbs */}
            <div className="liquid-glass rounded-[32px] p-7 flex flex-col items-center text-center">
              <Avatar
                name={selectedLog.name}
                avatarUrl={selectedContact?.avatarUrl}
                color={selectedContact?.avatarColor ?? '#8E8E93'}
                size="xl"
                className="ring-4 ring-white/60 dark:ring-white/10 shadow-lg"
              />
              <h2 className="font-display text-2xl font-bold text-[#1C1C1E] dark:text-[#F2F2F7] mt-4">
                {selectedLog.name}
              </h2>
              <p className="text-[14.5px] text-[#636366] dark:text-[#AEAEB2] tabular-nums mt-1">
                {selectedLog.phone} · {selectedLog.phoneLabel}
              </p>

              {/* iOS 27 Circular Liquid Glass Action Orbs */}
              <div className="flex items-center justify-center gap-7 mt-7">
                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onMessage(selectedLog.contactId, selectedLog.name, selectedLog.phone)
                    }
                    aria-label="Message"
                    className="liquid-glass-orb w-14 h-14 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] hover:scale-105 active:scale-95"
                  >
                    <MessageSquare className="w-6 h-6" />
                  </button>
                  <span className="text-[12px] font-medium text-[#3A3A3C] dark:text-[#AEAEB2]">
                    Message
                  </span>
                </div>

                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onCall({
                        contactId: selectedLog.contactId,
                        name: selectedLog.name,
                        phone: selectedLog.phone,
                        routeMode: selectedLog.routeMode,
                        callKind: 'audio',
                      })
                    }
                    aria-label="Call"
                    className="w-14 h-14 rounded-full bg-[#34C759] dark:bg-[#30D158] text-white shadow-lg shadow-[#34C759]/30 flex items-center justify-center hover:scale-105 active:scale-95 transition-transform"
                  >
                    <Phone className="w-6 h-6 fill-white" />
                  </button>
                  <span className="text-[12px] font-semibold text-[#248A3D] dark:text-[#30D158]">
                    Call
                  </span>
                </div>

                <div className="flex flex-col items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() =>
                      onCall({
                        contactId: selectedLog.contactId,
                        name: selectedLog.name,
                        phone: selectedLog.phone,
                        routeMode: 'server-routed',
                        callKind: 'video',
                      })
                    }
                    aria-label="Video"
                    className="liquid-glass-orb w-14 h-14 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] hover:scale-105 active:scale-95"
                  >
                    <Video className="w-6 h-6" />
                  </button>
                  <span className="text-[12px] font-medium text-[#3A3A3C] dark:text-[#AEAEB2]">
                    Video
                  </span>
                </div>
              </div>
            </div>

            {/* Call Activity Sheet */}
            <div className="bg-white/85 dark:bg-[#1C1C1E]/85 backdrop-blur-xl rounded-[26px] border border-black/[0.06] dark:border-white/[0.08] overflow-hidden">
              <div className="px-5 py-3.5 border-b border-black/[0.06] dark:border-white/[0.08] flex items-center justify-between">
                <h3 className="text-[14px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7]">
                  Call Activity
                </h3>
                <span className="text-[13px] text-[#636366] dark:text-[#AEAEB2]">
                  {selectedLog.routeMode === 'server-routed'
                    ? 'Server Bridge HD'
                    : 'Carrier VoLTE'}
                </span>
              </div>
              <ul className="divide-y divide-black/[0.06] dark:divide-white/[0.08]">
                {relatedHistory.map((item) => (
                  <li
                    key={item.id}
                    className="px-5 py-3.5 flex items-center justify-between text-[14px]"
                  >
                    <div className="flex items-center gap-2.5">
                      {renderDirectionIcon(item)}
                      <span className="font-medium text-[#1C1C1E] dark:text-[#F2F2F7]">
                        {item.direction === 'server-routed'
                          ? 'Server-Routed Call'
                          : item.direction === 'missed'
                            ? 'Missed Call'
                            : item.direction === 'outgoing'
                              ? 'Outgoing Call'
                              : 'Incoming Call'}
                      </span>
                    </div>
                    <div className="text-[#636366] dark:text-[#AEAEB2] tabular-nums">
                      <span>{item.timestamp}</span>
                      {item.durationSec > 0 && (
                        <>
                          <span aria-hidden="true"> · </span>
                          <span>{formatShortDuration(item.durationSec)}</span>
                        </>
                      )}
                    </div>
                  </li>
                ))}
              </ul>
            </div>

            {!selectedContact && (
              <button
                type="button"
                onClick={() => onAddContactFromNumber(selectedLog.phone)}
                className="liquid-glass-orb w-full min-h-[50px] rounded-full px-5 flex items-center justify-center gap-2 text-[15px] font-semibold text-[#007AFF] dark:text-[#0A84FF]"
              >
                <UserPlus className="w-4 h-4" />
                <span>Create New Contact</span>
              </button>
            )}
          </div>
        ) : (
          <div className="flex-1 flex items-center justify-center p-8 text-center text-[#8E8E93]">
            Select a call entry to inspect route details and history.
          </div>
        )}
      </section>
    </div>
  );
}
