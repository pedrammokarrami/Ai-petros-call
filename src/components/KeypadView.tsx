import { useState, useEffect, useCallback } from 'react';
import { Phone, Delete, UserPlus, MessageSquare, Server, Radio } from 'lucide-react';
import type { Contact, RouteMode } from '../types';
import { findContactByPhone, formatPhoneNumber } from '../utils/phoneLogic';
import { Avatar } from './Avatar';

interface KeypadViewProps {
  contacts: Contact[];
  defaultRouteMode: RouteMode;
  onCall: (params: {
    contactId?: string;
    name: string;
    phone: string;
    routeMode: RouteMode;
    callKind?: 'audio' | 'video';
  }) => void;
  onMessage: (contactId?: string, name?: string, phone?: string) => void;
  onAddToContacts: (phone: string) => void;
}

const DIAL_KEYS: Array<{ digit: string; letters: string }> = [
  { digit: '1', letters: '' },
  { digit: '2', letters: 'ABC' },
  { digit: '3', letters: 'DEF' },
  { digit: '4', letters: 'GHI' },
  { digit: '5', letters: 'JKL' },
  { digit: '6', letters: 'MNO' },
  { digit: '7', letters: 'PQRS' },
  { digit: '8', letters: 'TUV' },
  { digit: '9', letters: 'WXYZ' },
  { digit: '*', letters: '' },
  { digit: '0', letters: '+' },
  { digit: '#', letters: '' },
];

export function KeypadView({
  contacts,
  defaultRouteMode,
  onCall,
  onMessage,
  onAddToContacts,
}: KeypadViewProps) {
  const [rawDigits, setRawDigits] = useState('');
  const [routeMode, setRouteMode] = useState<RouteMode>(defaultRouteMode);

  const formattedNumber = formatPhoneNumber(rawDigits);
  const matchedContact = findContactByPhone(contacts, rawDigits);
  const quickDialContacts = contacts.filter((c) => c.favorite).slice(0, 4);

  const appendDigit = useCallback((d: string) => {
    setRawDigits((prev) => (prev.length >= 16 ? prev : prev + d));
  }, []);

  const backspace = useCallback(() => {
    setRawDigits((prev) => prev.slice(0, -1));
  }, []);

  const initiateDial = useCallback(() => {
    if (!rawDigits) return;
    const displayNum = formattedNumber || rawDigits;
    onCall({
      contactId: matchedContact?.id,
      name: matchedContact?.name ?? displayNum,
      phone: matchedContact?.phone ?? displayNum,
      routeMode,
      callKind: 'audio',
    });
  }, [rawDigits, formattedNumber, matchedContact, routeMode, onCall]);

  useEffect(() => {
    const onKeyDown = (e: KeyboardEvent) => {
      if (
        document.activeElement &&
        ['INPUT', 'TEXTAREA'].includes(document.activeElement.tagName)
      ) {
        return;
      }
      if (/^[0-9*#]$/.test(e.key)) {
        e.preventDefault();
        appendDigit(e.key);
      } else if (e.key === 'Backspace') {
        e.preventDefault();
        backspace();
      } else if (e.key === 'Enter' && rawDigits) {
        e.preventDefault();
        initiateDial();
      }
    };
    window.addEventListener('keydown', onKeyDown);
    return () => window.removeEventListener('keydown', onKeyDown);
  }, [appendDigit, backspace, initiateDial, rawDigits]);

  return (
    <div className="flex flex-col lg:flex-row h-full w-full overflow-y-auto ios-scroll lg:p-3 lg:pl-1.5 lg:gap-3">
      {/* Main Dial Pad Column */}
      <div className="flex-1 flex flex-col items-center justify-center px-6 pt-4 pb-28 md:pb-6 bg-white/90 dark:bg-[#161618]/90 lg:rounded-[30px] lg:border border-black/[0.06] dark:border-white/[0.1]">
        {/* Liquid Glass Route Toggle Capsule */}
        <button
          type="button"
          onClick={() =>
            setRouteMode((m) => (m === 'server-routed' ? 'carrier' : 'server-routed'))
          }
          className="liquid-glass-orb min-h-[38px] px-4 py-1.5 rounded-full text-[13px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center gap-2 mb-5 hover:scale-[1.02] active:scale-95"
        >
          {routeMode === 'server-routed' ? (
            <>
              <Server className="w-3.5 h-3.5 text-[#007AFF] dark:text-[#0A84FF]" />
              <span>Route: Server Bridge HD</span>
            </>
          ) : (
            <>
              <Radio className="w-3.5 h-3.5 text-[#FF9500]" />
              <span>Route: Carrier Line</span>
            </>
          )}
        </button>

        {/* Live Number Readout */}
        <div className="w-full min-h-[82px] flex flex-col items-center justify-center text-center mb-4">
          <div
            data-testid="keypad-readout"
            className="font-display text-3xl sm:text-4xl font-semibold tracking-tight text-[#1C1C1E] dark:text-[#F2F2F7] tabular-nums min-h-[44px] flex items-center justify-center break-all"
          >
            {formattedNumber || (
              <span className="text-[#C7C7CC] dark:text-[#48484A]">Enter number</span>
            )}
          </div>

          <div className="min-h-[28px] mt-1 flex items-center justify-center">
            {matchedContact ? (
              <span className="text-[14px] font-semibold text-[#007AFF] dark:text-[#0A84FF]">
                {matchedContact.name} · {matchedContact.phoneLabel}
              </span>
            ) : rawDigits.length >= 3 ? (
              <button
                type="button"
                onClick={() => onAddToContacts(formattedNumber || rawDigits)}
                className="inline-flex items-center gap-1.5 text-[14px] font-semibold text-[#007AFF] dark:text-[#0A84FF] hover:opacity-80 py-1 px-3 rounded-full"
              >
                <UserPlus className="w-4 h-4" />
                <span>Add Number</span>
              </button>
            ) : null}
          </div>
        </div>

        {/* Liquid Glass Sphere Numeric Grid */}
        <div className="grid grid-cols-3 gap-x-6 gap-y-4 w-full max-w-[296px]">
          {DIAL_KEYS.map((item) => (
            <button
              key={item.digit}
              type="button"
              onClick={() => appendDigit(item.digit)}
              aria-label={`Dial ${item.digit}`}
              className="liquid-glass-orb w-[76px] h-[76px] mx-auto rounded-full hover:scale-[1.03] active:scale-92 flex flex-col items-center justify-center select-none focus:outline-none focus-visible:ring-2 focus-visible:ring-[#007AFF]"
            >
              <span className="font-display text-[28px] font-medium leading-none text-[#1C1C1E] dark:text-[#F2F2F7] tabular-nums">
                {item.digit}
              </span>
              {item.letters ? (
                <span className="text-[10px] font-bold tracking-[0.16em] text-[#636366] dark:text-[#AEAEB2] mt-1 leading-none">
                  {item.letters}
                </span>
              ) : (
                <span className="h-[10px] mt-1" aria-hidden="true" />
              )}
            </button>
          ))}
        </div>

        {/* Bottom Action Row: Message Orb / Green Call Sphere / Backspace Orb */}
        <div className="grid grid-cols-3 gap-x-6 items-center w-full max-w-[296px] mt-5">
          <div className="flex justify-center">
            {rawDigits && (
              <button
                type="button"
                onClick={() =>
                  onMessage(
                    matchedContact?.id,
                    matchedContact?.name ?? (formattedNumber || rawDigits),
                    matchedContact?.phone ?? (formattedNumber || rawDigits),
                  )
                }
                aria-label="Message entered number"
                className="liquid-glass-orb w-14 h-14 rounded-full flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] active:scale-92"
              >
                <MessageSquare className="w-5 h-5" />
              </button>
            )}
          </div>

          <button
            type="button"
            onClick={initiateDial}
            disabled={!rawDigits}
            aria-label="Place Call"
            className="w-[76px] h-[76px] mx-auto rounded-full bg-[#34C759] dark:bg-[#30D158] hover:brightness-105 active:scale-92 disabled:opacity-40 text-white flex items-center justify-center shadow-xl shadow-[#34C759]/30 transition-all focus:outline-none focus-visible:ring-2 focus-visible:ring-[#34C759]"
          >
            <Phone className="w-8 h-8 fill-white" />
          </button>

          <div className="flex justify-center">
            {rawDigits && (
              <button
                type="button"
                onClick={backspace}
                aria-label="Backspace"
                className="liquid-glass-orb w-14 h-14 rounded-full flex items-center justify-center text-[#636366] dark:text-[#AEAEB2] active:scale-92"
              >
                <Delete className="w-5 h-5" />
              </button>
            )}
          </div>
        </div>
      </div>

      {/* Desktop Right Column: Quick Dial Liquid Glass Cards */}
      <aside className="hidden lg:flex flex-col w-[370px] xl:w-[410px] shrink-0 lg:rounded-[30px] bg-[#F2F2F7]/70 dark:bg-[#0D0D10]/80 lg:border border-black/[0.05] dark:border-white/[0.08] p-6 space-y-5">
        <div>
          <h2 className="font-display text-lg font-bold text-[#1C1C1E] dark:text-[#F2F2F7]">
            Quick Dial
          </h2>
          <p className="text-[13px] text-[#636366] dark:text-[#AEAEB2] mt-0.5">
            Tap a favorite to load their number or call directly
          </p>
        </div>

        <div className="space-y-3">
          {quickDialContacts.map((contact) => (
            <div
              key={contact.id}
              className="liquid-glass rounded-full p-2.5 pl-3 flex items-center justify-between gap-3"
            >
              <button
                type="button"
                onClick={() => setRawDigits(contact.phone.replace(/[^\d]/g, '').slice(-10))}
                className="flex items-center gap-3 min-w-0 flex-1 text-left"
              >
                <Avatar
                  name={contact.name}
                  avatarUrl={contact.avatarUrl}
                  color={contact.avatarColor}
                  size="sm"
                />
                <div className="min-w-0">
                  <div className="text-[14.5px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] truncate">
                    {contact.name}
                  </div>
                  <div className="text-[12.5px] text-[#636366] dark:text-[#AEAEB2] tabular-nums truncate">
                    {contact.phone}
                  </div>
                </div>
              </button>

              <button
                type="button"
                onClick={() =>
                  onCall({
                    contactId: contact.id,
                    name: contact.name,
                    phone: contact.phone,
                    routeMode: contact.routeMode,
                    callKind: contact.preferredRoute,
                  })
                }
                aria-label={`Quick call ${contact.name}`}
                className="w-11 h-11 rounded-full bg-[#34C759]/15 dark:bg-[#30D158]/22 text-[#248A3D] dark:text-[#30D158] flex items-center justify-center hover:scale-105 active:scale-95 transition-transform shrink-0"
              >
                <Phone className="w-4 h-4" />
              </button>
            </div>
          ))}
        </div>
      </aside>
    </div>
  );
}
