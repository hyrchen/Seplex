import { useId } from 'react';
import { cn } from '@/lib/utils';

/**
 * Seplex 专属几何标志：圆角对话气泡 + 抽象双弧 "S" 流线
 */
export function BrandLogo({
  size = 44,
  className,
  label,
}: {
  size?: number;
  className?: string;
  label?: string;
}) {
  const id = useId();
  const bgId = `${id}-bg`;
  const shineId = `${id}-shine`;

  return (
    <svg
      width={size}
      height={size}
      viewBox="0 0 64 64"
      fill="none"
      xmlns="http://www.w3.org/2000/svg"
      role={label ? 'img' : undefined}
      aria-label={label}
      aria-hidden={label ? undefined : true}
      className={cn('shrink-0 select-none', className)}
    >
      <defs>
        <linearGradient id={bgId} x1="8" y1="6" x2="56" y2="58" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#4CA9FF" />
          <stop offset="52%" stopColor="#3390EC" />
          <stop offset="100%" stopColor="#5B5CE6" />
        </linearGradient>
        <linearGradient id={shineId} x1="16" y1="12" x2="48" y2="52" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="1" />
          <stop offset="100%" stopColor="#E6F2FF" stopOpacity="0.92" />
        </linearGradient>
      </defs>
      <rect width="64" height="64" rx="18" fill={`url(#${bgId})`} />
      <rect
        x="1"
        y="1"
        width="62"
        height="62"
        rx="17"
        stroke="#FFFFFF"
        strokeOpacity="0.18"
        strokeWidth="1.5"
      />
      {/* 极简圆润对话气泡外框（左下小尾翼） */}
      <path
        d="M32 14C20.954 14 12 21.835 12 31.5C12 35.69 13.688 39.535 16.506 42.548C16.122 45.284 14.956 47.624 13.94 49.06C13.527 49.643 13.998 50.433 14.706 50.335C18.234 49.847 21.484 48.613 23.81 47.308C26.323 48.39 29.094 49 32 49C43.046 49 52 41.165 52 31.5C52 21.835 43.046 14 32 14Z"
        fill={`url(#${shineId})`}
      />
      {/* 气泡内交织双弧抽象 "S" 徽记 */}
      <path
        d="M38.8 25.1C37.2 23.4 34.8 22.5 31.9 22.5C27.5 22.5 24.4 24.8 24.4 27.9C24.4 31.1 27.1 32.3 31.6 33.1L33.5 33.5C36.4 34.0 37.9 34.9 37.9 36.8C37.9 38.9 35.6 40.3 32.3 40.3C29.4 40.3 27.0 39.2 25.3 37.3"
        stroke={`url(#${bgId})`}
        strokeWidth="4.4"
        strokeLinecap="round"
        strokeLinejoin="round"
      />
      <circle cx="40.5" cy="24.2" r="2.2" fill="#5B5CE6" />
    </svg>
  );
}
