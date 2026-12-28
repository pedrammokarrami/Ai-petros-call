import { LogOut, RefreshCw, Smartphone } from 'lucide-react';

interface PairingSheetProps {
  deviceName?: string | null;
  deviceId?: string | null;
  localUrls?: string[];
  onPairAgain: () => void;
  onUnpair: () => void;
  onClose: () => void;
}

export function PairingSheet({
  deviceName,
  deviceId,
  localUrls = [],
  onPairAgain,
  onUnpair,
  onClose,
}: PairingSheetProps) {
  return (
    <div
      role="dialog"
      aria-modal="true"
      aria-label="Phone pairing"
      onClick={onClose}
      className="fixed inset-0 z-50 bg-black/35 backdrop-blur-md flex items-center justify-center p-4"
    >
      <div
        onClick={(e) => e.stopPropagation()}
        className="liquid-glass w-full max-w-sm rounded-[32px] overflow-hidden"
      >
        <div className="px-5 py-4 border-b border-black/[0.06] dark:border-white/[0.1] flex items-center justify-between">
          <h2 className="font-display text-lg font-bold text-[#1C1C1E] dark:text-[#F2F2F7]">
            Phone pairing
          </h2>
          <button
            type="button"
            onClick={onClose}
            className="liquid-glass-orb min-h-[38px] px-4 rounded-full text-[14px] font-semibold text-[#007AFF] dark:text-[#0A84FF]"
          >
            Close
          </button>
        </div>

        <div className="p-5 space-y-4">
          <div className="flex items-center gap-3">
            <div className="w-11 h-11 rounded-full bg-[#007AFF]/15 dark:bg-[#0A84FF]/25 flex items-center justify-center text-[#007AFF] dark:text-[#0A84FF] shrink-0">
              <Smartphone className="w-5 h-5" aria-hidden="true" />
            </div>
            <div className="min-w-0">
              <div className="text-[15px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] truncate">
                {deviceName || 'Paired phone'}
              </div>
              <div className="text-[12px] text-[#636366] dark:text-[#AEAEB2] truncate">
                {deviceId ? `Linked to ${deviceId}` : 'This browser is paired with a phone'}
              </div>
            </div>
          </div>

          <button
            type="button"
            onClick={onPairAgain}
            className="w-full min-h-[46px] rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-white text-[15px] font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
          >
            <RefreshCw className="w-4 h-4" aria-hidden="true" />
            Pair again
          </button>

          <button
            type="button"
            onClick={onUnpair}
            className="w-full min-h-[46px] rounded-full border border-[#FF3B30]/30 bg-[#FF3B30]/10 text-[#FF3B30] text-[15px] font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
          >
            <LogOut className="w-4 h-4" aria-hidden="true" />
            Unpair
          </button>

          <p className="text-[12px] text-[#636366] dark:text-[#AEAEB2] text-center leading-snug">
            Unpairing signs this browser out of the phone. To link again, type the 6-digit code shown
            in the Android app.
          </p>

          {localUrls.length > 0 && (
            <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.1] space-y-2">
              <div className="text-[12px] font-semibold text-[#636366] dark:text-[#AEAEB2] text-center">
                Phone local address (WiFi / Bluetooth)
              </div>
              {localUrls.map((url) => (
                <a
                  key={url}
                  href={`${url}/`}
                  className="w-full min-h-[42px] rounded-full liquid-glass-orb text-[13px] font-semibold text-[#007AFF] dark:text-[#0A84FF] flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
                >
                  Open {url.replace(/^https?:\/\//, '')}
                </a>
              ))}
              <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2] text-center leading-snug">
                Works without internet on the same WiFi, or over the phone&apos;s Bluetooth
                tethering network.
              </p>
            </div>
          )}

          {localUrls.length > 0 && (
            <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.1] space-y-2">
              <div className="text-[12px] font-semibold text-[#636366] dark:text-[#AEAEB2] text-center">
                Phone local address (WiFi / Bluetooth)
              </div>
              {localUrls.map((url) => (
                <a
                  key={url}
                  href={`${url}/`}
                  className="w-full min-h-[42px] rounded-full liquid-glass-orb text-[13px] font-semibold text-[#007AFF] dark:text-[#0A84FF] flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
                >
                  Open {url.replace(/^https?:\/\//, '')}
                </a>
              ))}
              <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2] text-center leading-snug">
                Works without internet on the same WiFi, or over the phone&apos;s Bluetooth
                tethering network.
              </p>
            </div>
          )}

          <div className="pt-4 border-t border-black/[0.06] dark:border-white/[0.1] space-y-2">
            <div className="text-[12px] font-semibold text-[#636366] dark:text-[#AEAEB2] text-center">
              iPhone app (SideStore · free Apple ID)
            </div>
            <a
              href="api/ipa"
              download="petros-call.ipa"
              className="w-full min-h-[42px] rounded-full liquid-glass-orb text-[13.5px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
            >
              Download iOS IPA
            </a>
            <div className="grid grid-cols-2 gap-2">
              <a
                href="install-mac.command"
                download="install-mac.command"
                className="min-h-[42px] rounded-full liquid-glass-orb text-[13px] font-semibold text-[#007AFF] dark:text-[#0A84FF] flex items-center justify-center active:scale-[0.98] transition-all"
              >
                Install on Mac
              </a>
              <a
                href="install-windows.cmd"
                download="install-windows.cmd"
                className="min-h-[42px] rounded-full liquid-glass-orb text-[13px] font-semibold text-[#007AFF] dark:text-[#0A84FF] flex items-center justify-center active:scale-[0.98] transition-all"
              >
                Install on Windows
              </a>
            </div>
            <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2] text-center leading-snug">
              The Mac/Windows installers download the IPA and iloader and open it ready to sign in
              with your free Apple ID.
            </p>
          </div>
        </div>
      </div>
    </div>
  );
}
