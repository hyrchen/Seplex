import { useId } from 'react';
import { cn } from '@/lib/utils';

const SQUIRCLE_PATH =
  'M20 0 H44 C57.5 0 64 6.5 64 20 V44 C64 57.5 57.5 64 44 64 H20 C6.5 64 0 57.5 0 44 V20 C0 6.5 6.5 0 20 0 Z';
const SQUIRCLE_RIM_PATH =
  'M20 0.75 H44 C57.1 0.75 63.25 6.9 63.25 20 V44 C63.25 57.1 57.1 63.25 44 63.25 H20 C6.9 63.25 0.75 57.1 0.75 44 V20 C0.75 6.9 6.9 0.75 20 0.75 Z';
const PEBBLE_PATH =
  'M25.5 14 H38.5 C45.4 14 51 19.6 51 26.5 V37.5 C51 44.4 45.4 50 38.5 50 H17.5 C15 50 13 48 13 45.5 V26.5 C13 19.6 18.6 14 25.5 14 Z';

/**
 * Seplex 专属几何标志（密语折波）：靛钴清透超椭圆底 + 极简对话廓形 + S 形负空间折波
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
  const sheenId = `${id}-sheen`;
  const rimId = `${id}-rim`;
  const upperId = `${id}-upper`;
  const lowerId = `${id}-lower`;
  const pebbleId = `${id}-pebble`;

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
        <linearGradient id={bgId} x1="6" y1="4" x2="58" y2="60" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#2E69F0" />
          <stop offset="54%" stopColor="#2353CE" />
          <stop offset="100%" stopColor="#183799" />
        </linearGradient>
        <radialGradient
          id={sheenId}
          cx="0"
          cy="0"
          r="1"
          gradientUnits="userSpaceOnUse"
          gradientTransform="translate(16 7) rotate(52) scale(48 44)"
        >
          <stop offset="0%" stopColor="#82B6FF" stopOpacity="0.34" />
          <stop offset="100%" stopColor="#82B6FF" stopOpacity="0" />
        </radialGradient>
        <linearGradient id={rimId} x1="32" y1="0" x2="32" y2="64" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" stopOpacity="0.30" />
          <stop offset="100%" stopColor="#FFFFFF" stopOpacity="0.06" />
        </linearGradient>
        <linearGradient id={upperId} x1="14" y1="14" x2="46" y2="38" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#FFFFFF" />
          <stop offset="100%" stopColor="#EFF5FF" />
        </linearGradient>
        <linearGradient id={lowerId} x1="20" y1="28" x2="50" y2="50" gradientUnits="userSpaceOnUse">
          <stop offset="0%" stopColor="#D6E6FF" />
          <stop offset="100%" stopColor="#AECCFF" />
        </linearGradient>
        <clipPath id={pebbleId}>
          <path d={PEBBLE_PATH} />
        </clipPath>
      </defs>
      <path d={SQUIRCLE_PATH} fill={`url(#${bgId})`} />
      <path d={SQUIRCLE_PATH} fill={`url(#${sheenId})`} />
      <path d={SQUIRCLE_RIM_PATH} stroke={`url(#${rimId})`} strokeWidth="1.2" />
      <g clipPath={`url(#${pebbleId})`}>
        <path
          d="M10 10 H54 V19.6 C44.5 19.6 39.8 25.2 33.8 29.2 C27.8 33.2 22.8 37.8 10 37.8 Z"
          fill={`url(#${upperId})`}
        />
        <path
          d="M54 54 H10 V44.4 C19.5 44.4 24.2 38.8 30.2 34.8 C36.2 30.8 41.2 26.2 54 26.2 Z"
          fill={`url(#${lowerId})`}
        />
      </g>
    </svg>
  );
}
