import { useState } from 'react';
import { Lock, Radio } from 'lucide-react';
import { setToken } from '../api';

interface UnlockScreenProps {
  onUnlocked: () => void;
  error?: string | null;
}

export function UnlockScreen({ onUnlocked, error }: UnlockScreenProps) {
  const [value, setValue] = useState('');
  const [busy, setBusy] = useState(false);

  const submit = async (e: React.FormEvent) => {
    e.preventDefault();
    const token = value.trim();
    if (!token || busy) return;
    setBusy(true);
    setToken(token);
    try {
      await onUnlocked();
    } catch {
      /* the error message is rendered by the parent through the error prop */
    } finally {
      setBusy(false);
    }
  };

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
            Enter the access token from your Petros Call server to read and send messages.
          </p>
        </div>

        <div className="w-full liquid-glass-orb h-12 rounded-full flex items-center pl-4 pr-2 gap-2">
          <Lock className="w-4 h-4 text-[#8E8E93] shrink-0" aria-hidden="true" />
          <input
            type="password"
            value={value}
            onChange={(e) => setValue(e.target.value)}
            placeholder="Access token"
            aria-label="Access token"
            autoComplete="current-password"
            autoFocus
            className="flex-1 bg-transparent text-[15px] text-[#1C1C1E] dark:text-[#F2F2F7] placeholder:text-[#8E8E93] focus:outline-none min-w-0"
          />
        </div>

        {error && (
          <p role="alert" className="text-[12.5px] font-medium text-[#FF3B30]">
            {error}
          </p>
        )}

        <button
          type="submit"
          disabled={!value.trim() || busy}
          className="w-full min-h-[46px] rounded-full bg-[#007AFF] dark:bg-[#0A84FF] text-white text-[15px] font-semibold disabled:opacity-40 active:scale-[0.98] transition-all"
        >
          {busy ? 'Unlocking…' : 'Unlock'}
        </button>
      </form>
    </div>
  );
}
