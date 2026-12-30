// 协议常量与类型骨架（阶段 0 仅占位，业务实现见后续阶段）

// 阅后即焚模式与预设秒数
export const BURN_MODES = ['off', 'view_once', 'seconds'] as const;
export type BurnMode = (typeof BURN_MODES)[number];
export const BURN_PRESET_SECONDS = [3, 5, 10, 30, 60] as const;
export const BURN_CUSTOM_SECONDS_MIN = 1;
export const BURN_CUSTOM_SECONDS_MAX = 86400;

// 保留策略预设（秒）
export const RETENTION_MODES = ['forever', 'duration', 'at'] as const;
export type RetentionMode = (typeof RETENTION_MODES)[number];
export const RETENTION_PRESET_SECONDS = [
  60,
  300,
  1800,
  3600,
  86400,
  604800,
  2592000,
] as const;

// WebSocket 事件名常量
export const WS_EVENTS = {
  MESSAGE_NEW: 'message.new',
  MESSAGE_REVEALED: 'message.revealed',
  MESSAGE_DESTROYED: 'message.destroyed',
  MESSAGE_EXPIRED: 'message.expired',
  MESSAGE_RECALLED: 'message.recalled',
  DEVICE_KEY_CHANGED: 'device.key_changed',
} as const;
export type WsEventName = (typeof WS_EVENTS)[keyof typeof WS_EVENTS];

// API 错误码常量骨架
export const API_ERROR_CODES = {
  UNAUTHORIZED: 'UNAUTHORIZED',
  FORBIDDEN: 'FORBIDDEN',
  NOT_FOUND: 'NOT_FOUND',
  VALIDATION_ERROR: 'VALIDATION_ERROR',
  RATE_LIMITED: 'RATE_LIMITED',
  INVITE_INVALID: 'INVITE_INVALID',
  INTERNAL_ERROR: 'INTERNAL_ERROR',
} as const;
export type ApiErrorCode = (typeof API_ERROR_CODES)[keyof typeof API_ERROR_CODES];
