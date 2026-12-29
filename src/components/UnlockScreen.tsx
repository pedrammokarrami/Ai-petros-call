import { useEffect, useRef, useState } from 'react';
import { KeyRound, Radio, Download, QrCode } from 'lucide-react';
import jsQR from 'jsqr';
import { parsePairQr } from '../utils/e2e';

export interface PairScan {
  deviceId?: string;
  key?: string;
  name?: string;
}

interface UnlockScreenProps {
  onUnlocked: (code: string, scan?: PairScan) => Promise<void>;
  error?: string | null;
  hint?: string | null;
}

const CODE_LENGTH = 6;

export function UnlockScreen({ onUnlocked, error, hint }: UnlockScreenProps) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);
  const [scanning, setScanning] = useState(false);
  const [scanError, setScanError] = useState<string | null>(null);
  const videoRef = useRef<HTMLVideoElement | null>(null);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const code = value.trim();
    if (code.length !== CODE_LENGTH || busy) return;
    setBusy(true);
    try {
      await onUnlocked(code);
    } catch {
      /* the error message is rendered by the parent through the error prop */
    } finally {
      setBusy(false);
    }
  };

  const submitScan = async (code: string, scan: PairScan) => {
    setScanning(false);
    setValue(code);
    setBusy(true);
    try {
      await onUnlocked(code, scan);
    } catch {
      /* the error message is rendered by the parent through the error prop */
    } finally {
      setBusy(false);
    }
  };
  const submitScanRef = useRef(submitScan);
  submitScanRef.current = submitScan;

  // QR pairing: the Android app shows a QR with its device id, rotating code and
  // E2E public key; scanning it exchanges keys and pairs the browser.
  useEffect(() => {
    if (!scanning) return undefined;
    let cancelled = false;
    let raf = 0;
    let stream: MediaStream | null = null;
    const run = async () => {
      try {
        if (!navigator.mediaDevices?.getUserMedia) {
          throw new Error('camera unavailable');
        }
        stream = await navigator.mediaDevices.getUserMedia({
          video: { facingMode: 'environment' },
          audio: false,
        });
        if (cancelled) {
          stream.getTracks().forEach((track) => track.stop());
          return;
        }
        const video = videoRef.current;
        if (!video) return;
        video.srcObject = stream;
        await video.play().catch(() => undefined);
        const canvas = document.createElement('canvas');
        const ctx = canvas.getContext('2d', { willReadFrequently: true });
        const tick = () => {
          if (cancelled) return;
          const element = videoRef.current;
          if (element && ctx && element.readyState >= 2 && element.videoWidth > 0) {
            canvas.width = element.videoWidth;
            canvas.height = element.videoHeight;
            ctx.drawImage(element, 0, 0, canvas.width, canvas.height);
            const image = ctx.getImageData(0, 0, canvas.width, canvas.height);
            const found = jsQR(image.data, image.width, image.height, {
              inversionAttempts: 'dontInvert',
            });
            if (found?.data) {
              const parsed = parsePairQr(found.data);
              if (parsed) {
                void submitScanRef.current(parsed.code, {
                  deviceId: parsed.deviceId,
                  key: parsed.key,
                  name: parsed.name,
                });
                return;
              }
            }
          }
          raf = requestAnimationFrame(tick);
        };
        raf = requestAnimationFrame(tick);
      } catch {
        if (!cancelled) {
          setScanning(false);
          setScanError('Camera permission is needed to scan the QR code. Type the 6-digit code instead.');
        }
      }
    };
    void run();
    return () => {
      cancelled = true;
      cancelAnimationFrame(raf);
      stream?.getTracks().forEach((track) => track.stop());
    };
  }, [scanning]);

  return (
    <div className="h-dvh w-screen flex items-center justify-center bg-gradient-to-br from-[#ECEFF6] via-[#F2F3F8] to-[#E6ECF5] dark:from-[#06070A] dark:via-[#0B0C10] dark:to-[#11131A] text-[#1C1C1E] dark:text-[#F2F2F7] p-5">
      <form
        onSubmit={submit}
        aria-label="Unlock Relay"
        className="liquid-glass w-full max-w-sm rounded-[32px] p-7 flex flex-col items-center text-center gap-5"
      >
        <div className="w-14 h-14 rounded-full bg-[#007AFF] dark:bg-[#0A84FF] flex items-center justify-center text-white shadow-lg shadow-[#007AFF]/25">
          <Radio className="w-6 h-6" aria-hidden="true" />
        </div>

        <div className="space-y-1.5">
          <h1 className="font-display text-[20px] font-bold tracking-tight">Relay is locked</h1>
          <p className="text-[13.5px] text-[#636366] dark:text-[#AEAEB2] leading-snug">
            Type the 6-digit code shown in the Petros Call Android app, or scan its pairing QR code.
            The code changes every minute.
          </p>
        </div>

        <div className="w-full liquid-glass-orb h-14 rounded-full flex items-center pl-4 pr-2 gap-2">
          <KeyRound className="w-4 h-4 text-[#8E8E93] shrink-0" aria-hidden="true" />
          <input
            type="text"
            inputMode="numeric"
            pattern="[0-9]*"
            maxLength={CODE_LENGTH}
            value={value}
            onChange={(e) => setValue(e.target.value.replace(/[^0-9]/g, '').slice(0, CODE_LENGTH))}
            placeholder="6-digit code"
            aria-label="Pair code"
            autoComplete="one-time-code"
            autoFocus
            className="flex-1 bg-transparent text-[22px] tracking-[0.35em] font-semibold tabular-nums text-[#1C1C1E] dark:text-[#F2F2F7] placeholder:text-[#8E8E93] placeholder:tracking-normal placeholder:text-[15px] placeholder:font-normal focus:outline-none min-w-0"
          />
        </div>

        {hint && !error && (
          <p className="text-[12.5px] font-medium text-[#636366] dark:text-[#AEAEB2]">{hint}</p>
        )}
        {error && (
          <p role="alert" className="text-[12.5px] font-medium text-[#FF3B30]">
            {error}
          </p>
        )}
        {scanError && (
          <p role="alert" className="text-[12.5px] font-medium text-[#FF3B30]">
            {scanError}
          </p>
        )}

        <button
          type="submit"
          disabled={value.length !== CODE_LENGTH || busy}
          className="w-full min-h-[46px] rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-white text-[15px] font-semibold disabled:opacity-40 active:scale-[0.98] transition-all"
        >
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>

        <button
          type="button"
          onClick={() => {
            setScanError(null);
            setScanning(true);
          }}
          className="w-full min-h-[46px] rounded-full border border-[#007AFF]/30 bg-[#007AFF]/10 text-[#007AFF] dark:text-[#0A84FF] text-[14.5px] font-semibold flex items-center justify-center gap-2 active:scale-[0.98] transition-all"
        >
          <QrCode className="w-4 h-4" aria-hidden="true" />
          Scan pairing QR code
        </button>

        <a
          href="api/apk"
          download="petros-call.apk"
          className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-[#007AFF] dark:text-[#0A84FF] underline-offset-4 hover:underline"
        >
          <Download className="w-4 h-4" aria-hidden="true" />
          Download the Android app (APK)
        </a>
      </form>

      {scanning && (
        <div
          role="dialog"
          aria-modal="true"
          aria-label="Scan pairing QR code"
          className="fixed inset-0 z-50 bg-black/85 flex flex-col items-center justify-center gap-4 p-5"
        >
          <video
            ref={videoRef}
            playsInline
            muted
            className="w-full max-w-sm aspect-square rounded-[28px] bg-black object-cover"
          />
          <p className="text-white text-[13px] text-center max-w-xs">
            Point the camera at the QR code on the Android app&apos;s pairing section.
          </p>
          <button
            type="button"
            onClick={() => setScanning(false)}
            className="min-h-[44px] px-6 rounded-full bg-white text-[#1C1C1E] text-[14.5px] font-semibold"
          >
            Cancel
          </button>
        </div>
      )}
    </div>
  );
}
