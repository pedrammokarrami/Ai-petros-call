import { useState } from 'react';
import { LogOut, RefreshCw, Smartphone, Volume2, CheckCircle2, AlertTriangle, XCircle } from 'lucide-react';
import { api, type AudioCheck, type DeviceSim } from '../api';
import { parseAdbPairInput } from '../utils/adbPair';

interface PairingSheetProps {
  deviceName?: string | null;
  deviceId?: string | null;
  deviceModel?: string | null;
  localUrls?: string[];
  sims?: DeviceSim[];
  audioChecks?: AudioCheck[];
  e2eFingerprint?: string;
  onPairAgain: () => void;
  onUnpair: () => void;
  onClose: () => void;
}

function simTitle(sim: DeviceSim): string {
  const slot = typeof sim.slot === 'number' ? `SIM ${sim.slot + 1}` : `SIM ${sim.id}`;
  return sim.name ? `${slot} · ${sim.name}` : slot;
}

function resultLabel(result: string): string {
  if (result === 'pass') return 'Call audio works';
  if (result === 'one-way') return 'Call audio is one-way';
  if (result === 'weak') return 'Call audio is quiet';
  return 'Call audio failed';
}

export function PairingSheet({
  deviceName,
  deviceId,
  deviceModel,
  localUrls = [],
  sims = [],
  audioChecks = [],
  e2eFingerprint = '',
  onPairAgain,
  onUnpair,
  onClose,
}: PairingSheetProps) {
  const currentModel = deviceModel || null;
  const currentCheck = currentModel
    ? audioChecks.find((check) => check.model === currentModel)
    : audioChecks[0];
  const [adbInput, setAdbInput] = useState('');
  const [adbBusy, setAdbBusy] = useState(false);
  const [adbMessage, setAdbMessage] = useState('');
  const [adbTone, setAdbTone] = useState<'idle' | 'ok' | 'error'>('idle');

  const pairHelper = async () => {
    const parsed = parseAdbPairInput(adbInput);
    if (!parsed) {
      setAdbTone('error');
      setAdbMessage('Type the 6-digit code and port shown in the popup (e.g. 123456 37291).');
      return;
    }
    setAdbBusy(true);
    setAdbTone('idle');
    setAdbMessage('Sending the code to the phone…');
    try {
      const res = await api.adbPair(parsed.code, parsed.port, parsed.host || undefined);
      let command = res.command;
      if (!command && res.queued && res.commandId) {
        const deadline = Date.now() + 45000;
        while (Date.now() < deadline) {
          await new Promise((resolve) => setTimeout(resolve, 800));
          try {
            const poll = await api.commandStatus(res.commandId);
            if (poll.command && (poll.command.status === 'done' || poll.command.status === 'failed')) {
              command = poll.command;
              break;
            }
          } catch {
            /* keep polling until the deadline */
          }
        }
        if (!command) {
          setAdbTone('error');
          setAdbMessage(
            'The phone did not answer. Make sure Petros Call is open and its listener is running, then try again.',
          );
          return;
        }
      }
      if (!command) {
        setAdbTone('error');
        setAdbMessage('The phone did not accept the request. Try again.');
        return;
      }
      if (command.status === 'done') {
        setAdbTone('ok');
        setAdbMessage(
          'Paired ✓ The helper is connecting on the phone. The Android app shows its status line.',
        );
        setAdbInput('');
      } else {
        setAdbTone('error');
        setAdbMessage(command.error || 'Pairing failed on the phone.');
      }
    } catch (err) {
      setAdbTone('error');
      setAdbMessage(err instanceof Error ? err.message : 'Could not reach the phone.');
    } finally {
      setAdbBusy(false);
    }
  };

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
        className="liquid-glass w-full max-w-sm max-h-[88vh] overflow-y-auto ios-scroll rounded-[32px]"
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
              {deviceModel && (
                <div className="text-[11px] text-[#636366] dark:text-[#AEAEB2] truncate">
                  {deviceModel}
                </div>
              )}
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

          <div
            data-testid="e2e-fingerprint"
            className="pt-4 border-t border-black/[0.06] dark:border-white/[0.1] space-y-1.5 text-center"
          >
            <div className="text-[12px] font-semibold text-[#636366] dark:text-[#AEAEB2]">
              End-to-end encryption
            </div>
            {e2eFingerprint ? (
              <>
                <div className="font-mono-tabular text-[13px] font-semibold tracking-wide text-[#1C1C1E] dark:text-[#F2F2F7]">
                  {e2eFingerprint}
                </div>
                <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2] leading-snug">
                  Compare this key fingerprint with the one shown in the Android app. Messages, call
                  numbers and call audio are sealed with this key; the relay only forwards them
                  encrypted.
                </p>
              </>
            ) : (
              <p className="text-[12px] text-[#636366] dark:text-[#AEAEB2] leading-snug">
                No encryption key shared yet. Pair again (or scan the QR code) to exchange keys.
              </p>
            )}
          </div>

          {sims.length > 0 && (
            <div
              data-testid="paired-sims"
              className="pt-4 border-t border-black/[0.06] dark:border-white/[0.1] space-y-1.5"
            >
              <div className="text-[12px] font-semibold text-[#636366] dark:text-[#AEAEB2] text-center">
                SIM cards on the phone
              </div>
              {sims.map((sim) => (
                <div
                  key={sim.id}
                  className="w-full min-h-[38px] rounded-full liquid-glass-orb text-[12.5px] font-semibold text-[#1C1C1E] dark:text-[#F2F2F7] flex items-center justify-between px-4 gap-2"
                >
                  <span className="truncate">{simTitle(sim)}</span>
                  {sim.number && (
                    <span className="text-[#636366] dark:text-[#AEAEB2] tabular-nums shrink-0">
                      {sim.number}
                    </span>
                  )}
                </div>
              ))}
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

          <div
            data-testid="adb-helper"
            className="pt-4 border-t border-black/[0.06] dark:border-white/[0.1] space-y-2"
          >
            <div className="text-[12px] font-semibold text-[#636366] dark:text-[#AEAEB2] text-center">
              Android call-audio helper
            </div>
            <p className="text-[11px] text-[#636366] dark:text-[#AEAEB2] text-center leading-snug">
              On the Android phone tap &quot;Connect audio helper&quot;, then in Wireless debugging tap
              &quot;Pair device with pairing code&quot;. Keep that popup open and type its 6-digit code
              and port here (e.g. 123456 37291). If the phone already paired and asks for the port,
              enter the &quot;IP address &amp; Port&quot; shown at the top of Wireless debugging
              instead (e.g. 192.168.1.209:41483).
            </p>
            <input
              value={adbInput}
              onChange={(event) => setAdbInput(event.target.value)}
              placeholder="123456 37291"
              inputMode="text"
              autoCapitalize="off"
              autoCorrect="off"
              spellCheck={false}
              className="w-full min-h-[44px] rounded-full bg-black/[0.05] dark:bg-white/[0.08] px-4 text-center text-[15px] font-semibold tracking-wide text-[#1C1C1E] dark:text-[#F2F2F7] outline-none"
            />
            <button
              type="button"
              onClick={() => void pairHelper()}
              disabled={adbBusy}
              className="w-full min-h-[46px] rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-white text-[15px] font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all disabled:opacity-60"
            >
              {adbBusy ? 'Pairing…' : 'Pair helper'}
            </button>
            {adbMessage && (
              <p
                role="status"
                className={`text-[12px] text-center leading-snug font-semibold ${
                  adbTone === 'ok'
                    ? 'text-[#248A3D] dark:text-[#30D158]'
                    : adbTone === 'error'
                      ? 'text-[#D70015] dark:text-[#FF453A]'
                      : 'text-[#636366] dark:text-[#AEAEB2]'
                }`}
              >
                {adbMessage}
              </p>
            )}
          </div>

          <div
            data-testid="call-audio-check"
            className="pt-4 border-t border-black/[0.06] dark:border-white/[0.1] space-y-2"
          >
            <div className="text-[12px] font-semibold text-[#636366] dark:text-[#AEAEB2] text-center">
              Call audio check
            </div>
            {currentCheck ? (
              <div
                className={`w-full rounded-2xl px-4 py-2.5 text-[12.5px] font-semibold flex items-center gap-2 ${
                  currentCheck.result === 'pass'
                    ? 'bg-[#34C759]/12 text-[#248A3D] dark:text-[#30D158]'
                    : currentCheck.result === 'weak' || currentCheck.result === 'one-way'
                      ? 'bg-[#FF9500]/12 text-[#C93400] dark:text-[#FF9F0A]'
                      : 'bg-[#FF3B30]/12 text-[#D70015] dark:text-[#FF453A]'
                }`}
              >
                {currentCheck.result === 'pass' ? (
                  <CheckCircle2 className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : currentCheck.result === 'weak' || currentCheck.result === 'one-way' ? (
                  <AlertTriangle className="w-4 h-4 shrink-0" aria-hidden="true" />
                ) : (
                  <XCircle className="w-4 h-4 shrink-0" aria-hidden="true" />
                )}
                <span className="min-w-0">
                  <span className="block truncate">
                    {currentCheck.model}: {resultLabel(currentCheck.result)}
                  </span>
                  <span className="block text-[11px] font-normal opacity-80">
                    {currentCheck.android ? `Android ${currentCheck.android} · ` : ''}
                    level {currentCheck.rms}
                  </span>
                </span>
              </div>
            ) : (
              <p className="text-[12px] text-[#636366] dark:text-[#AEAEB2] text-center leading-snug flex items-center justify-center gap-1.5">
                <Volume2 className="w-3.5 h-3.5" aria-hidden="true" />
                Not tested yet. Run the audio check in the Android app.
              </p>
            )}
            {audioChecks.length > 0 && (
              <div className="space-y-1">
                <div className="text-[11px] font-semibold text-[#636366] dark:text-[#AEAEB2] text-center">
                  Tested phones
                </div>
                {audioChecks.slice(0, 6).map((check) => (
                  <div
                    key={check.id}
                    className="flex items-center justify-between gap-2 px-2 py-1 text-[11.5px] text-[#636366] dark:text-[#AEAEB2]"
                  >
                    <span className="truncate">
                      {check.model}
                      {check.android ? ` · Android ${check.android}` : ''}
                    </span>
                    <span
                      className={`shrink-0 font-semibold ${
                        check.result === 'pass'
                          ? 'text-[#248A3D] dark:text-[#30D158]'
                          : check.result === 'weak' || check.result === 'one-way'
                            ? 'text-[#C93400] dark:text-[#FF9F0A]'
                            : 'text-[#D70015] dark:text-[#FF453A]'
                      }`}
                    >
                      {check.result === 'pass'
                        ? 'passed'
                        : check.result === 'one-way'
                          ? 'one-way'
                          : check.result === 'weak'
                            ? 'quiet'
                            : 'failed'}
                    </span>
                  </div>
                ))}
              </div>
            )}
          </div>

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
