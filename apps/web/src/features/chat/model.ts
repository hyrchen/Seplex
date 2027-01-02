import type {
  GroupMessageListItem,
  MessageListItem,
  MessageReactionSummary,
  UserRole,
} from '@seplex/shared';
import type { openMessaging, Payload } from '@/core/messaging';
import { burnState } from '@/core/policy';
import type { ApiClient, WsConnectionStatus, WsEvent } from '@/core/api';

export type Chat = Awaited<ReturnType<typeof openMessaging>>;
export type Person = Awaited<ReturnType<ApiClient['users']>>['users'][number];
export type Room = {
  group: boolean;
  id: string;
  name: string;
  displayName?: string | null;
  bio?: string | null;
  description?: string | null;
  announcement?: string | null;
  announcementUpdatedAt?: string | null;
  announcementUpdatedBy?: string | null;
  avatarId?: string | null;
  peerRole?: UserRole;
  saved?: boolean;
  unreadCount?: number;
  pinnedAt?: string | null;
  muted?: boolean;
  manualUnread?: boolean;
  archived?: boolean;
  muteAll?: boolean;
  allowMemberMentionAll?: boolean;
  allowMemberEditName?: boolean;
  allowMemberEditDescription?: boolean;
};
export type Message = GroupMessageListItem | MessageListItem;
export type Signal =
  WsEvent | { type: 'remove'; id: string } | { type: 'refresh' } | { type: 'keys'; id: string };
export type Hub = {
  outbox: import('./outbox').Outbox;
  chat: Chat;
  listeners: Set<(event: Signal) => void>;
  notify: (text: string) => void;
  refresh: () => void;
  sendTyping: (toUserId: string) => void;
  sendGroupTyping: (groupId: string) => void;
  onlineIds: ReadonlySet<string>;
  typingMap: ReadonlyMap<string, ReadonlySet<string>>;
  connectionStatus: WsConnectionStatus;
};
export const roomKey = (room: Pick<Room, 'group' | 'id'>) =>
  room.group ? 'group:' + room.id : room.id;

const MENTION_ALL_TEXT_RE =
  /(?:^|[^a-zA-Z0-9._+-])@(?:所有人|all)(?=$|[^a-zA-Z0-9_\u4e00-\u9fa5.-])/i;
const MENTION_ALL_ZH_RE =
  /(?:^|[^a-zA-Z0-9._+-])@所有人(?=$|[^a-zA-Z0-9_\u4e00-\u9fa5.-])/;

/** 检测消息正文是否包含独立的 @所有人 或 @all 提及 */
export function hasMentionAllText(text: string): boolean {
  return MENTION_ALL_TEXT_RE.test(text);
}

/** 检测消息正文是否包含显式的中文 @所有人 提及 */
export function hasMentionAllChineseText(text: string): boolean {
  return MENTION_ALL_ZH_RE.test(text);
}

/** 判定给定群角色在当前群设置下是否允许触发 @所有人 */
export function canUseMentionAll(
  allowMemberMentionAll: boolean | undefined,
  role: 'owner' | 'admin' | 'member' | undefined,
): boolean {
  if (allowMemberMentionAll !== false) return true;
  return role === 'owner' || role === 'admin';
}

/** 将 Markdown 文本压缩为适合横幅与摘要展示的单行纯文本 */
export function stripMarkdownPreview(text: string): string {
  return text
    .replace(/```[\s\S]*?```/g, ' [代码] ')
    .replace(/!\[([^\]]*)\]\([^)]+\)/g, '$1')
    .replace(/\[([^\]]+)\]\([^)]+\)/g, '$1')
    .replace(/`([^`\n]+)`/g, '$1')
    .replace(/(^|\n)\s{0,3}(?:#{1,6}\s+|>\s*|[-*+]\s+(?:\[[ xX]\]\s+)?|\d+\.\s+)/g, '$1')
    .replace(/(\*\*|__|~~|\|\|)(.*?)\1/g, '$2')
    .replace(/\*([^*\n]+)\*/g, '$1')
    .replace(/\s+/g, ' ')
    .trim();
}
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
// 只有已应用的更新能淘汰同代首屏；发起请求本身不意味着已有可展示的数据。
export class HistoryRequests {
  private generation = 0;
  private sequence = 0;
  private applied = 0;
  resetPending = true;

  start(reset = false, paging = false) {
    if (reset) {
      this.generation++;
      this.resetPending = true;
    }
    const epoch = this.generation;
    const token = paging ? this.sequence : ++this.sequence;
    return {
      canReport: () => epoch === this.generation && (paging || token > this.applied),
      accept: () => {
        if (epoch !== this.generation) return 'ignore';
        if (paging) return 'merge';
        if (token <= this.applied) return 'ignore';
        this.applied = token;
        const replace = this.resetPending;
        this.resetPending = false;
        return replace ? 'replace' : 'merge';
      },
    };
  }
}

export function filterRooms<T extends { name: string }>(items: T[], query: string) {
  const term = query.trim().toLowerCase();
  return term ? items.filter((item) => item.name.toLowerCase().includes(term)) : items;
}

export type Terminal = 'destroyed' | 'recalled';
export function terminalEvent(event: Signal): { id: string; status: Terminal } | null {
  if (event.type === 'group.message.recalled' || event.type === 'message.recalled')
    return { id: event.data.messageId, status: 'recalled' };
  if (
    event.type === 'group.message.destroyed' ||
    event.type === 'message.destroyed' ||
    event.type === 'group.message.expired' ||
    event.type === 'message.expired'
  )
    return { id: event.data.messageId, status: 'destroyed' };
  return null;
}
export function tombstone<T extends { status: string }>(m: T, reason: Terminal) {
  const status = m.status === 'recalled' ? 'recalled' : reason;
  return 'ciphertext' in m ? { ...m, status, ciphertext: null } : { ...m, status, envelope: null };
}

function sanitizePreviewText(text: string): string {
  return text
    .replace(/\|\|((?:(?!\|\|)[^\n])+?)\|\|/g, '••••')
    .replace(/\s+/g, ' ')
    .trim();
}

export function payloadPreview(payload?: Payload): string {
  if (!payload) return '加密消息';
  if (payload.type === 'text') return sanitizePreviewText(payload.text).slice(0, 90);
  if (payload.type === 'album') {
    const tag = `[相册 · ${payload.attachments.length} 张图片]`;
    return payload.text ? `${tag} ${sanitizePreviewText(payload.text).slice(0, 80)}` : tag;
  }
  if (payload.type === 'file') {
    const isAudio =
      /^audio\//i.test(payload.attachment.mime) ||
      /\.(mp3|wav|ogg|m4a|flac|aac|opus)$/i.test(payload.attachment.filename || '');
    const tag = `${isAudio ? '[音频]' : '[文件]'} ${payload.attachment.filename || '未命名文件'}`;
    return payload.text ? `${tag} · ${sanitizePreviewText(payload.text).slice(0, 70)}` : tag;
  }
  if (payload.type === 'voice') {
    const secs = Math.max(1, Math.round(payload.attachment.duration ?? 1));
    return `[语音 ${secs}″]`;
  }
  const tag = payload.type === 'image' ? '[图片]' : '[视频]';
  return payload.text ? `${tag} ${sanitizePreviewText(payload.text).slice(0, 80)}` : tag;
}

export function applyReactionEvent(
  list: MessageReactionSummary[],
  emoji: string,
  active: boolean,
  isSelf: boolean,
): MessageReactionSummary[] {
  const next = list.map((r) => ({ ...r }));
  const hit = next.find((r) => r.emoji === emoji);
  if (active) {
    if (hit) {
      if (!isSelf || !hit.reacted) hit.count += 1;
      if (isSelf) hit.reacted = true;
    } else {
      next.push({ emoji, count: 1, reacted: isSelf });
    }
  } else if (hit) {
    if (!isSelf || hit.reacted) hit.count -= 1;
    if (isSelf) hit.reacted = false;
  }
  return next.filter((r) => r.count > 0);
}

export function merge<T extends { id: string; createdAt: string; status: string }>(
  old: T[],
  incoming: T[],
  removed: ReadonlyMap<string, Terminal>,
) {
  const byId = new Map<string, T>();
  for (const m of [...old, ...incoming]) {
    const reason = removed.get(m.id);
    byId.set(m.id, reason ? tombstone(m, reason) : m);
  }
  return [...byId.values()].sort((a, b) => Date.parse(a.createdAt) - Date.parse(b.createdAt));
}
