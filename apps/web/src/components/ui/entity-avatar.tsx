import { useEffect, useState } from 'react';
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
  return (
    SENDER_NAME_COLORS[hashIndex(seed || 'u', SENDER_NAME_COLORS.length)] ?? SENDER_NAME_COLORS[0]
  );
}

export function avatarUrl(avatarId?: string | null): string | undefined {
  return avatarId ? `/api/avatars/${encodeURIComponent(avatarId)}` : undefined;
}

/**
 * 居中裁切并压缩头像为 256×256 正方形图片（通过 Canvas 重绘自动剥离 EXIF）。
 */
export async function prepareAvatarBlob(file: File): Promise<Blob> {
  if (!file.type.startsWith('image/') || file.type === 'image/svg+xml') {
    throw new Error('请选择 PNG、JPEG 或 WebP 格式的图片');
  }
  const bmp = await createImageBitmap(file).catch(() => {
    throw new Error('浏览器无法解析该图片');
  });
  try {
    const size = 256;
    const side = Math.min(bmp.width, bmp.height);
    const sx = Math.floor((bmp.width - side) / 2);
    const sy = Math.floor((bmp.height - side) / 2);
    const canvas = document.createElement('canvas');
    canvas.width = size;
    canvas.height = size;
    const ctx = canvas.getContext('2d');
    if (!ctx) throw new Error('无法处理头像图片');
    ctx.drawImage(bmp, sx, sy, side, side, 0, 0, size, size);
    const mime = file.type === 'image/png' ? 'image/png' : 'image/jpeg';
    return await new Promise<Blob>((resolve, reject) =>
      canvas.toBlob(
        (blob) => (blob ? resolve(blob) : reject(new Error('头像编码失败'))),
        mime,
        0.86,
      ),
    );
  } finally {
    bmp.close();
  }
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
  avatarId,
  group = false,
  size = 'md',
  className,
}: {
  seed: string;
  name: string;
  avatarId?: string | null;
  group?: boolean;
  size?: keyof typeof SIZE_CLASSES;
  className?: string;
}) {
  const [broken, setBroken] = useState(false);
  useEffect(() => {
    setBroken(false);
  }, [avatarId]);

  const src = broken ? undefined : avatarUrl(avatarId);
  const gradient =
    AVATAR_GRADIENTS[hashIndex(seed || name, AVATAR_GRADIENTS.length)] ?? AVATAR_GRADIENTS[0];
  const initial = (Array.from(name.trim())[0] ?? '?').toUpperCase();

  return (
    <span
      aria-hidden="true"
      className={cn(
        'relative inline-grid shrink-0 select-none place-items-center overflow-hidden rounded-full bg-gradient-to-br font-semibold text-white shadow-xs',
        gradient,
        SIZE_CLASSES[size],
        className,
      )}
    >
      {src ? (
        <img
          src={src}
          alt=""
          className="size-full object-cover"
          onError={() => setBroken(true)}
        />
      ) : group ? (
        <Users size={ICON_SIZES[size]} strokeWidth={2.1} />
      ) : (
        initial
      )}
    </span>
  );
}
