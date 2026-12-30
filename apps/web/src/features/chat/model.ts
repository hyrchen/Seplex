import type { GroupMessageListItem, MessageListItem } from '@sepril/shared';
import type { openMessaging } from '@/core/messaging';
import { burnState } from '@/core/policy';
import type { ApiClient, WsEvent } from '@/core/api';

export type Chat = Awaited<ReturnType<typeof openMessaging>>;
export type Person = Awaited<ReturnType<ApiClient['users']>>['users'][number];
export type Room = { group: boolean; id: string; name: string };
export type Message = GroupMessageListItem | MessageListItem;
export type Signal =
  WsEvent | { type: 'remove'; id: string } | { type: 'refresh' } | { type: 'keys'; id: string };
export type Hub = {
  chat: Chat;
  listeners: Set<(event: Signal) => void>;
  notify: (text: string) => void;
  refresh: () => void;
};
export const roomKey = (room: Pick<Room, 'group' | 'id'>) =>
  room.group ? 'group:' + room.id : room.id;
export function stamp(value: string | null, now = new Date()) {
  if (!value) return '暂无消息';
  const d = new Date(value),
    pad = (n: number) => String(n).padStart(2, '0');
  const day =
    d.toDateString() === now.toDateString()
      ? ''
      : `${d.getFullYear() === now.getFullYear() ? '' : d.getFullYear() + '/'}${d.getMonth() + 1}/${d.getDate()} `;
  return `${day}${pad(d.getHours())}:${pad(d.getMinutes())}`;
}
export function dimensions(w: number, h: number, max: number): [number, number] {
  const ratio = Math.min(1, max / Math.max(w, h));
  return [Math.max(1, Math.round(w * ratio)), Math.max(1, Math.round(h * ratio))];
}
export function duration(value: string, unit: number, max: number) {
  const seconds = Number(value) * unit;
  if (!/^\d+$/.test(value) || seconds < 1 || seconds > max)
    throw new RangeError(`请输入 1 至 ${Math.floor(max / unit)} 的整数`);
  return seconds;
}
export function deadline(m: Pick<Message, 'burn' | 'revealedAt' | 'expiresAt'>) {
  return Math.min(
    m.expiresAt ? Date.parse(m.expiresAt) : Infinity,
    burnState(m.burn, m.revealedAt ? Date.parse(m.revealedAt) : null).deadline ?? Infinity,
  );
}
export function merge<T extends { id: string; createdAt: string }>(
  old: T[],
  incoming: T[],
  gone: Set<string>,
) {
  const byId = new Map<string, T>();
  for (const m of [...old, ...incoming]) if (!gone.has(m.id)) byId.set(m.id, m);
  return [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}
