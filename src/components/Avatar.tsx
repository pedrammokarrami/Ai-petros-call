import { useState } from 'react';
import { Phone } from 'lucide-react';
import { getInitials } from '../utils/phoneLogic';

interface AvatarProps {
  name: string;
  avatarUrl?: string;
  color?: string;
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl';
  className?: string;
}

const SIZE_CLASSES: Record<NonNullable<AvatarProps['size']>, string> = {
  xs: 'w-8 h-8 text-xs',
  sm: 'w-10 h-10 text-sm',
  md: 'w-11 h-11 text-sm',
  lg: 'w-14 h-14 text-lg',
  xl: 'w-24 h-24 text-2xl',
};

export function Avatar({
  name,
  avatarUrl,
  color = '#007AFF',
  size = 'md',
  className = '',
}: AvatarProps) {
  const [imgError, setImgError] = useState(false);
  const sizeCls = SIZE_CLASSES[size];

  if (avatarUrl && !imgError) {
    return (
      <img
        src={avatarUrl}
        alt={name}
        referrerPolicy="no-referrer"
        onError={() => setImgError(true)}
        className={`${sizeCls} rounded-full object-cover shrink-0 bg-black/5 dark:bg-white/10 ${className}`}
      />
    );
  }

  const initials = getInitials(name);

  return (
    <div
      aria-label={name}
      style={{
        background: `linear-gradient(135deg, ${color}E6, ${color}99)`,
      }}
      className={`${sizeCls} rounded-full shrink-0 flex items-center justify-center font-display font-semibold text-white tracking-tight select-none ${className}`}
    >
      {initials === '#' ? <Phone className="w-[42%] h-[42%]" aria-hidden="true" /> : initials}
    </div>
  );
}
