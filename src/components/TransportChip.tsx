import { useEffect, useState } from 'react';
import { Bluetooth, Globe, Lock, Pin, Wifi } from 'lucide-react';
import {
  transportLabel,
  type TransportCandidate,
  type TransportKind,
} from '../utils/transport';

interface TransportChipProps {
  candidates: TransportCandidate[];
  currentUrl: string;
  pinned: TransportKind | null;
  onPin: (kind: TransportKind | null) => void;
  onSwitch: (candidate: TransportCandidate) => void;
}

const KIND_ICON = {
  web: Globe,
  wifi: Wifi,
  bluetooth: Bluetooth,
} as const;

/** Small status chip with a lock: shows the active transport (Web, WiFi or
 *  Bluetooth) and lets the visitor switch to another one or pin it. */
export function TransportChip({
  candidates,
  currentUrl,
  pinned,
  onPin,
  onSwitch,
}: TransportChipProps) {
  const [open, setOpen] = useState(false);
  useEffect(() => {
    if (!open) return undefined;
    const onKey = (event: KeyboardEvent) => {
      if (event.key === 'Escape') setOpen(false);
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, [open]);
  const current =
    candidates.find((candidate) => candidate.url === currentUrl) ?? candidates[0];
  const kind: TransportKind = current?.kind ?? 'web';
  const Icon = KIND_ICON[kind];

  return (
    <div className="relative">
      <button
        type="button"
        onClick={() => setOpen((value) => !value)}
        aria-label={`Connection transport: ${transportLabel(kind)}`}
        aria-expanded={open}
        className="liquid-glass-orb h-9 px-2.5 rounded-full flex items-center gap-1.5 text-[11.5px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] whitespace-nowrap"
      >
        <Icon
          className={`w-3.5 h-3.5 ${
            kind === 'web'
              ? 'text-[#0A84FF]'
              : kind === 'wifi'
                ? 'text-[#34C759]'
                : 'text-[#5E5CE6]'
          }`}
          aria-hidden="true"
        />
        <Lock className="w-3 h-3 text-[#8E8E93]" aria-hidden="true" />
        <span>{transportLabel(kind)}</span>
      </button>

      {open && (
        <div
          role="dialog"
          aria-label="Connection transport"
          className="absolute right-0 top-11 z-40 w-[264px] rounded-[22px] bg-[#1C1C1E]/95 backdrop-blur-2xl border border-white/15 p-2 text-white shadow-2xl space-y-1"
        >
          <button
            type="button"
            aria-label="Close connection menu"
            tabIndex={-1}
            onClick={() => setOpen(false)}
            className="fixed inset-0 -z-10 cursor-default"
          />
          <div className="px-2.5 pt-1 pb-1.5 text-[11px] font-semibold uppercase tracking-wide text-[#AEAEB2]">
              Connection
            </div>
            {candidates.length === 0 && (
              <div className="px-2.5 py-2 text-[12.5px] text-[#AEAEB2]">
                No transport known yet.
              </div>
            )}
            {candidates.map((candidate) => {
              const ItemIcon = KIND_ICON[candidate.kind];
              const isCurrent = candidate.url === currentUrl;
              const isPinned = pinned === candidate.kind;
              return (
                <div
                  key={`${candidate.kind}-${candidate.url}`}
                  className="flex items-center gap-1 rounded-2xl bg-white/[0.06] px-1.5 py-1"
                >
                  <button
                    type="button"
                    onClick={() => {
                      setOpen(false);
                      if (!isCurrent) onSwitch(candidate);
                    }}
                    className="flex-1 min-w-0 flex items-center gap-2 px-1.5 py-1.5 text-left"
                  >
                    <ItemIcon className="w-4 h-4 shrink-0 text-[#0A84FF]" aria-hidden="true" />
                    <span className="min-w-0">
                      <span className="block text-[13px] font-semibold leading-tight">
                        {transportLabel(candidate.kind)}
                        {isCurrent ? ' · active' : ''}
                      </span>
                      <span className="block text-[10.5px] text-[#AEAEB2] truncate">
                        {candidate.url.replace(/^https?:\/\//, '')}
                      </span>
                    </span>
                  </button>
                  <button
                    type="button"
                    onClick={() => onPin(isPinned ? null : candidate.kind)}
                    aria-label={`Pin ${transportLabel(candidate.kind)}`}
                    aria-pressed={isPinned}
                    className={`w-8 h-8 rounded-full flex items-center justify-center shrink-0 ${
                      isPinned ? 'bg-[#0A84FF] text-white' : 'text-[#AEAEB2] hover:text-white'
                    }`}
                  >
                    <Pin className="w-3.5 h-3.5" aria-hidden="true" />
                  </button>
                </div>
              );
            })}
            {pinned && (
              <button
                type="button"
                onClick={() => onPin(null)}
                className="w-full min-h-[38px] rounded-2xl text-[12.5px] font-semibold text-[#0A84FF] hover:bg-white/10"
              >
                Automatic switching
              </button>
            )}
        </div>
      )}
    </div>
  );
}
