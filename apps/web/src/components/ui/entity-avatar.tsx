import { Users } from 'lucide-react';
import { cn } from '@/lib/utils';

// Telegram Web A 风格的 7 组确定性渐变头像色盘
const AVATAR_GRADIENTS = [
  'from-[#ff885e] to-[#ff516a]', // 珊瑚红
  'from-[#ffcd6a] to-[#ffa85c]', // 琥珀橙
  'from-[#82b1ff] to-[#665fff]', // 靛蓝紫
  'from-[#a0de7e] to-[#54cb68]', // 翡翠绿
  'from-[#53edd6] to-[#28c9b7]', // 青碧色
  'from-[#72d5fd] to-[#2a9ef1]', // 天空蓝
  'from-[#e0a2f3] to-[#d669ed]', // 兰花粉
] as const;

const SENDER_NAME_COLORS = [
  'text-[#d9485f] dark:text-[#ff8395]',
  'text-[#c77416] dark:text-[#ffbc6e]',
  'text-[#6c5ce7] dark:text-[#b4a8ff]',
  'text-[#2f9e44] dark:text-[#7ee08f]',
  'text-[#0c8599] dark:text-[#5de3d4]',
  'text-[#1971c2] dark:text-[#74c0fc]',
  'text-[#ae3ec9] dark:text-[#e599f7]',
] as const;

function hashIndex(seed: string, length: number): number {
  let hash = 0;
  for (let i = 0; i < seed.length; i++) {
    hash = (hash * 31 + seed.charCodeAt(i)) | 0;
  }
  return Math.abs(hash) % length;
}

export function senderNameColor(seed: string): string {
  return SENDER_NAME_COLORS[hashIndex(seed || 'u', SENDER_NAME_COLORS.length)] ?? SENDER_NAME_COLORS[0];
}

const SIZE_CLASSES = {
  xs: 'size-7 text-xs',
  sm: 'size-9 text-sm',
  md: 'size-11 text-[15px]',
  lg: 'size-12 text-base',
  xl: 'size-16 text-2xl',
} as const;

const ICON_SIZES = {
  xs: 13,
  sm: 16,
  md: 19,
  lg: 21,
  xl: 28,
} as const;

export function EntityAvatar({
  seed,
  name,
  group = false,
  size = 'md',
  className,
}: {
  seed: string;
  name: string;
  group?: boolean;
  size?: keyof typeof SIZE_CLASSES;
  className?: string;
}) {
  const gradient = AVATAR_GRADIENTS[hashIndex(seed || name, AVATAR_GRADIENTS.length)] ?? AVATAR_GRADIENTS[0];
  const initial = (Array.from(name.trim())[0] ?? '?').toUpperCase();

  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative inline-grid shrink-0 select-none place-items-center rounded-full bg-gradient-to-br font-semibold text-white shadow-xs',
        gradient,
        SIZE_CLASSES[size],
        className,
      )}
    >
      {group ? <Users size={ICON_SIZES[size]} strokeWidth={2.1} /> : initial}
    </span>
  );
}
