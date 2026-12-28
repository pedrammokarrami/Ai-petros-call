import { useState, useEffect } from 'react';
import {
  Phone,
  PhoneOff,
  Mic,
  MicOff,
  Volume2,
  Grid,
  UserPlus,
  Pause,
  Play,
  AudioLines,
  MessageSquare,
  Bell,
  Maximize2,
  Minimize2,
  Server,
  Radio,
  Check,
  X,
} from 'lucide-react';
import type {
  ActiveCallState,
  AudioRouteOption,
  Contact,
  IncomingCallState,
} from '../types';
import { formatCallDuration } from '../utils/phoneLogic';
import { Avatar } from './Avatar';

interface IncomingCallOverlayProps {
  incoming: IncomingCallState;
  onAccept: () => void;
  onDecline: () => void;
  onToggleExpand: () => void;
  onRemind: () => void;
  onQuickMessage: (text: string) => void;
}

const QUICK_REPLIES = [
  "Can't talk right now, what's up?",
  "I'll call you back in 10 minutes.",
  'On another call — text me!',
];

export function IncomingCallOverlay({
  incoming,
  onAccept,
  onDecline,
  onToggleExpand,
  onRemind,
  onQuickMessage,
}: IncomingCallOverlayProps) {
  const [showMessageMenu, setShowMessageMenu] = useState(false);

  if (!incoming.expanded) {
    // Dynamic-Island-inspired Liquid Glass floating capsule
    return (
      <div
        role="dialog"
        aria-label={`Incoming call from ${incoming.name}`}
        className="fixed top-3 left-1/2 -translate-x-1/2 z-50 w-[min(94vw,430px)] rounded-full bg-[#14151A]/85 backdrop-blur-3xl text-white border border-white/25 shadow-[0_18px_45px_rgba(0,0,0,0.45),inset_0_1.5px_1px_rgba(255,255,255,0.32)] px-3 py-2 transition-all"
      >
        <div className="flex items-center justify-between gap-3">
          <button
            type="button"
            onClick={onToggleExpand}
            className="flex items-center gap-3 min-w-0 flex-1 text-left focus:outline-none rounded-full"
          >
            <Avatar
              name={incoming.name}
              avatarUrl={incoming.avatarUrl}
              color={incoming.avatarColor}
              size="sm"
            />
            <div className="min-w-0">
              <div className="text-[11px] font-medium text-[#AEAEB2] flex items-center gap-1.5">
                <span>
                  {incoming.routeMode === 'server-routed'
                    ? 'Server-Routed Audio'
                    : 'Incoming Call'}
                </span>
              </div>
              <div className="font-display text-[15px] font-semibold truncate">
                {incoming.name}
              </div>
            </div>
          </button>

          <div className="flex items-center gap-2 shrink-0">
            <button
              type="button"
              onClick={onToggleExpand}
              aria-label="Expand incoming call"
              className="liquid-glass-dark-orb w-9 h-9 rounded-full flex items-center justify-center text-white/80 hover:text-white transition-transform active:scale-92"
            >
              <Maximize2 className="w-4 h-4" />
            </button>
            <button
              type="button"
              onClick={onDecline}
              aria-label="Decline call"
              className="w-11 h-11 rounded-full bg-[#FF3B30] hover:brightness-110 active:scale-92 flex items-center justify-center text-white shadow-lg shadow-[#FF3B30]/30 transition-all"
            >
              <PhoneOff className="w-5 h-5" />
            </button>
            <button
              type="button"
              onClick={onAccept}
              aria-label="Accept call"
              className="w-11 h-11 rounded-full bg-[#34C759] hover:brightness-110 active:scale-92 flex items-center justify-center text-white shadow-lg shadow-[#34C759]/30 transition-all"
            >
              <Phone className="w-5 h-5 fill-white" />
            </button>
          </div>
        </div>
      </div>
    );
  }

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Incoming call from ${incoming.name}`}
      className="fixed inset-0 z-50 bg-[#0D0F14]/92 backdrop-blur-3xl text-white flex flex-col justify-between px-6 py-10"
    >
      <div className="max-w-md w-full mx-auto flex justify-end">
        <button
          type="button"
          onClick={onToggleExpand}
          aria-label="Minimize to Dynamic Island banner"
          className="liquid-glass-dark-orb w-11 h-11 rounded-full flex items-center justify-center text-white/85"
        >
          <Minimize2 className="w-5 h-5" />
        </button>
      </div>

      <div className="flex flex-col items-center text-center space-y-3">
        <Avatar
          name={incoming.name}
          avatarUrl={incoming.avatarUrl}
          color={incoming.avatarColor}
          size="xl"
          className="ring-4 ring-white/20 shadow-2xl"
        />
        <div className="pt-2">
          <div className="text-[13px] font-medium text-[#AEAEB2] flex items-center justify-center gap-1.5">
            {incoming.routeMode === 'server-routed' ? (
              <>
                <Server className="w-3.5 h-3.5 text-[#0A84FF]" />
                <span>Relay Server-Routed {incoming.callKind === 'video' ? 'Video' : 'Audio'}</span>
              </>
            ) : (
              <>
                <Radio className="w-3.5 h-3.5 text-[#30D158]" />
                <span>Carrier Mobile Call</span>
              </>
            )}
          </div>
          <h2 className="font-display text-3xl sm:text-4xl font-bold mt-1.5">
            {incoming.name}
          </h2>
          <p className="text-[15px] text-[#AEAEB2] tabular-nums mt-1">{incoming.phone}</p>
        </div>
      </div>

      <div className="max-w-sm w-full mx-auto space-y-7">
        {showMessageMenu && (
          <div className="rounded-[26px] bg-white/12 backdrop-blur-2xl border border-white/20 overflow-hidden divide-y divide-white/12">
            {QUICK_REPLIES.map((reply) => (
              <button
                key={reply}
                type="button"
                onClick={() => onQuickMessage(reply)}
                className="w-full px-4 py-3 text-left text-[14px] text-white hover:bg-white/10 transition-colors"
              >
                {reply}
              </button>
            ))}
          </div>
        )}

        <div className="grid grid-cols-2 gap-6 text-center">
          <button
            type="button"
            onClick={onRemind}
            className="flex flex-col items-center justify-center gap-1.5 text-[13px] font-medium text-white/90"
          >
            <span className="liquid-glass-dark-orb w-12 h-12 rounded-full flex items-center justify-center">
              <Bell className="w-5 h-5" />
            </span>
            <span>Remind Me</span>
          </button>
          <button
            type="button"
            onClick={() => setShowMessageMenu((v) => !v)}
            className="flex flex-col items-center justify-center gap-1.5 text-[13px] font-medium text-white/90"
          >
            <span className="liquid-glass-dark-orb w-12 h-12 rounded-full flex items-center justify-center">
              <MessageSquare className="w-5 h-5" />
            </span>
            <span>Message</span>
          </button>
        </div>

        <div className="flex items-center justify-around pt-2">
          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={onDecline}
              aria-label="Decline incoming call"
              className="w-[74px] h-[74px] rounded-full bg-[#FF3B30] hover:brightness-110 active:scale-92 flex items-center justify-center shadow-xl shadow-[#FF3B30]/35 transition-all"
            >
              <PhoneOff className="w-7 h-7" />
            </button>
            <span className="text-[13px] font-medium text-white/85">Decline</span>
          </div>

          <div className="flex flex-col items-center gap-2">
            <button
              type="button"
              onClick={onAccept}
              aria-label="Accept incoming call"
              className="w-[74px] h-[74px] rounded-full bg-[#34C759] hover:brightness-110 active:scale-92 flex items-center justify-center shadow-xl shadow-[#34C759]/35 transition-all"
            >
              <Phone className="w-7 h-7 fill-white" />
            </button>
            <span className="text-[13px] font-medium text-white/85">Accept</span>
          </div>
        </div>
      </div>
    </div>
  );
}

interface ActiveCallOverlayProps {
  call: ActiveCallState;
  contacts: Contact[];
  lineLabel?: string;
  onEndCall: (durationSec: number) => void;
  onUpdateCall: (patch: Partial<ActiveCallState>) => void;
  onAddParticipantToast: (name: string) => void;
}

const AUDIO_ROUTES: AudioRouteOption[] = [
  'iPhone',
  'Speaker',
  'AirPods Pro',
  'Server Bridge',
];

export function ActiveCallOverlay({
  call,
  contacts,
  lineLabel,
  onEndCall,
  onUpdateCall,
  onAddParticipantToast,
}: ActiveCallOverlayProps) {
  const [elapsedSec, setElapsedSec] = useState(0);
  const [showInCallKeypad, setShowInCallKeypad] = useState(false);
  const [dtmfEntered, setDtmfEntered] = useState('');
  const [showRoutePicker, setShowRoutePicker] = useState(false);
  const [showAddCallPicker, setShowAddCallPicker] = useState(false);

  useEffect(() => {
    const id = window.setInterval(() => {
      setElapsedSec(Math.floor((Date.now() - call.startedAtMs) / 1000));
    }, 500);
    return () => window.clearInterval(id);
  }, [call.startedAtMs]);

  const controls = [
    {
      id: 'mute',
      label: call.muted ? 'Unmute' : 'Mute',
      icon: call.muted ? MicOff : Mic,
      active: call.muted,
      onClick: () => onUpdateCall({ muted: !call.muted }),
    },
    {
      id: 'keypad',
      label: 'Keypad',
      icon: Grid,
      active: showInCallKeypad,
      onClick: () => {
        setShowInCallKeypad((v) => !v);
        setShowRoutePicker(false);
        setShowAddCallPicker(false);
      },
    },
    {
      id: 'speaker',
      label: 'Speaker',
      icon: Volume2,
      active: call.speaker,
      onClick: () =>
        onUpdateCall({
          speaker: !call.speaker,
          audioRoute: !call.speaker ? 'Speaker' : 'iPhone',
        }),
    },
    {
      id: 'add-call',
      label: 'Add Call',
      icon: UserPlus,
      active: showAddCallPicker,
      onClick: () => {
        setShowAddCallPicker((v) => !v);
        setShowInCallKeypad(false);
        setShowRoutePicker(false);
      },
    },
    {
      id: 'hold',
      label: call.onHold ? 'Resume' : 'Hold',
      icon: call.onHold ? Play : Pause,
      active: call.onHold,
      onClick: () => onUpdateCall({ onHold: !call.onHold }),
    },
    {
      id: 'audio-route',
      label: 'Audio Route',
      icon: AudioLines,
      active: showRoutePicker,
      onClick: () => {
        setShowRoutePicker((v) => !v);
        setShowInCallKeypad(false);
        setShowAddCallPicker(false);
      },
    },
  ];

  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label={`Active call with ${call.name}`}
      className="fixed inset-0 z-50 bg-[#0D1017]/92 backdrop-blur-3xl text-white flex flex-col justify-between px-6 py-8 sm:py-12"
    >
      {/* Top Caller Info + Live Timer + Liquid Glass Status Capsule */}
      <div className="max-w-md w-full mx-auto flex flex-col items-center text-center pt-4">
        <div className="liquid-glass-dark-orb inline-flex items-center gap-2 px-4 py-1.5 rounded-full text-[12px] font-medium text-[#E5E5EA] mb-5">
          {call.routeMode === 'server-routed' ? (
            <Server className="w-3.5 h-3.5 text-[#0A84FF]" />
          ) : (
            <Radio className="w-3.5 h-3.5 text-[#30D158]" />
          )}
          <span>
            {call.routeMode === 'server-routed'
              ? 'Server-Routed HD'
              : 'Carrier Line'}
          </span>
          <span aria-hidden="true">·</span>
          <span>{call.audioRoute}</span>
          {lineLabel && (
            <>
              <span aria-hidden="true">·</span>
              <span>{lineLabel}</span>
            </>
          )}
        </div>

        <Avatar
          name={call.name}
          avatarUrl={call.avatarUrl}
          color={call.avatarColor}
          size="xl"
          className="ring-4 ring-white/15 shadow-2xl"
        />

        <h2 className="font-display text-3xl font-bold mt-4">{call.name}</h2>
        <p className="text-[14px] text-[#AEAEB2] tabular-nums mt-0.5">{call.phone}</p>

        <div
          data-testid="active-call-timer"
          className="font-mono-tabular text-[18px] font-medium text-[#30D158] mt-3"
        >
          {call.onHold ? 'CALL ON HOLD' : formatCallDuration(elapsedSec)}
        </div>
      </div>

      {/* Middle Optional Sub-Panels */}
      <div className="max-w-xs w-full mx-auto my-4">
        {showInCallKeypad && (
          <div className="rounded-[28px] bg-white/10 backdrop-blur-2xl border border-white/20 p-4 space-y-3">
            <div className="flex items-center justify-between px-2">
              <span className="font-mono-tabular text-lg tracking-wider min-h-[28px]">
                {dtmfEntered || 'DTMF Keypad'}
              </span>
              <button
                type="button"
                onClick={() => setShowInCallKeypad(false)}
                aria-label="Hide keypad"
                className="p-1 text-white/70 hover:text-white"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="grid grid-cols-3 gap-2.5">
              {['1', '2', '3', '4', '5', '6', '7', '8', '9', '*', '0', '#'].map((d) => (
                <button
                  key={d}
                  type="button"
                  onClick={() => setDtmfEntered((s) => `${s}${d}`.slice(-14))}
                  className="liquid-glass-dark-orb h-12 rounded-full active:scale-92 font-display text-xl font-medium transition-transform"
                >
                  {d}
                </button>
              ))}
            </div>
          </div>
        )}

        {showRoutePicker && (
          <div className="rounded-[26px] bg-[#1C1C1E]/90 backdrop-blur-2xl border border-white/20 overflow-hidden divide-y divide-white/10">
            {AUDIO_ROUTES.map((route) => {
              const selected = call.audioRoute === route;
              return (
                <button
                  key={route}
                  type="button"
                  onClick={() => {
                    onUpdateCall({
                      audioRoute: route,
                      speaker: route === 'Speaker',
                    });
                    setShowRoutePicker(false);
                  }}
                  className="w-full min-h-[46px] px-4 py-2.5 flex items-center justify-between text-[14px] hover:bg-white/10 transition-colors"
                >
                  <span className={selected ? 'font-semibold text-[#0A84FF]' : 'text-white'}>
                    {route}
                  </span>
                  {selected && <Check className="w-4 h-4 text-[#0A84FF]" />}
                </button>
              );
            })}
          </div>
        )}

        {showAddCallPicker && (
          <div className="rounded-[26px] bg-[#1C1C1E]/90 backdrop-blur-2xl border border-white/20 overflow-hidden">
            <div className="px-4 py-2.5 border-b border-white/10 flex items-center justify-between text-[13px] font-semibold text-[#AEAEB2]">
              <span>Merge Participant</span>
              <button
                type="button"
                onClick={() => setShowAddCallPicker(false)}
                aria-label="Close participant picker"
              >
                <X className="w-4 h-4" />
              </button>
            </div>
            <div className="max-h-44 overflow-y-auto divide-y divide-white/10">
              {contacts.slice(0, 5).map((c) => (
                <button
                  key={c.id}
                  type="button"
                  onClick={() => {
                    onAddParticipantToast(c.name);
                    setShowAddCallPicker(false);
                  }}
                  className="w-full min-h-[44px] px-4 py-2 flex items-center gap-3 text-left hover:bg-white/10"
                >
                  <Avatar name={c.name} avatarUrl={c.avatarUrl} color={c.avatarColor} size="xs" />
                  <span className="text-[14px] font-medium truncate">{c.name}</span>
                </button>
              ))}
            </div>
          </div>
        )}
      </div>

      {/* Bottom Circular Liquid Glass Controls & End Call Orb */}
      <div className="max-w-xs w-full mx-auto space-y-8">
        <div className="grid grid-cols-3 gap-x-5 gap-y-5">
          {controls.map((ctrl) => {
            const Icon = ctrl.icon;
            return (
              <div key={ctrl.id} className="flex flex-col items-center gap-1.5">
                <button
                  type="button"
                  onClick={ctrl.onClick}
                  aria-pressed={ctrl.active}
                  aria-label={ctrl.label}
                  className={`w-[66px] h-[66px] rounded-full flex items-center justify-center transition-all active:scale-92 ${
                    ctrl.active
                      ? 'bg-white text-[#1C1C1E] shadow-lg'
                      : 'liquid-glass-dark-orb text-white hover:scale-105'
                  }`}
                >
                  <Icon className="w-6 h-6" />
                </button>
                <span className="text-[12px] font-medium text-white/85 whitespace-nowrap">
                  {ctrl.label}
                </span>
              </div>
            );
          })}
        </div>

        <div className="flex justify-center">
          <button
            type="button"
            onClick={() => onEndCall(elapsedSec)}
            aria-label="End call"
            className="w-[74px] h-[74px] rounded-full bg-[#FF3B30] hover:brightness-110 active:scale-92 flex items-center justify-center shadow-xl shadow-[#FF3B30]/35 transition-all"
          >
            <PhoneOff className="w-7 h-7" />
          </button>
        </div>
      </div>
    </div>
  );
}
