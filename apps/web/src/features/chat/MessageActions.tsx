import { useEffect, useLayoutEffect, useRef, useState } from 'react';
import type {
  MemberPermissions,
  MessageReaderInfo,
  PinnedMessageInfo,
  ReactionDetailItem,
  UserRole,
} from '@seplex/shared';
import {
  Bookmark,
  CheckCircle2,
  ChevronDown,
  Copy,
  CornerUpRight,
  Download,
  Eye,
  Forward,
  History,
  Image as ImageIcon,
  Link2,
  MessageCircle,
  MessageSquareReply,
  Pencil,
  Pin,
  PinOff,
  Reply,
  Search,
  ShieldCheck,
  Undo2,
  X,
} from 'lucide-react';
import type { Payload } from '@/core/messaging';
import { api } from '@/lib/device';
import { explain, formatDateTime, userDisplayName } from '@/lib/account';
import type { UserTrustState } from '@/lib/chat-prefs';
import { cn } from '@/lib/utils';
import { Button } from '@/components/ui/button';
import { EntityAvatar } from '@/components/ui/entity-avatar';
import { Input } from '@/components/ui/input';
import { Content } from './Media';
import { Panel } from './Panel';
import { payloadPreview, roomKey, type Hub, type Message, type Room } from './model';

export const QUICK_REACTIONS = ['❤️', '🥰', '👍', '👎', '🔥', '👏', '😁'] as const;
const EXTRA_REACTIONS = ['🎉', '🤔', '🙏', '👀', '💯', '✨', '😭', '🫡'] as const;

export interface ContextMenuState {
  message: Message;
  payload?: Payload;
  mine: boolean;
  x: number;
  y: number;
}

export function MessageContextMenu({
  state,
  isAdmin,
  isPinned = false,
  onClose,
  onReact,
  onReply,
  onViewReplies,
  onViewDetails,
  onTogglePin,
  onEdit,
  onViewEditHistory,
  onCopyText,
  onCopyImage,
  onSaveMedia,
  onCopyLink,
  onForward,
  onSelect,
  onRecall,
}: {
  state: ContextMenuState;
  isAdmin: boolean;
  isPinned?: boolean;
  onClose: () => void;
  onReact: (emoji: string) => void;
  onReply: () => void;
  onViewReplies: () => void;
  onViewDetails?: () => void;
  onTogglePin?: () => void;
  onEdit: () => void;
  onViewEditHistory: () => void;
  onCopyText: () => void;
  onCopyImage?: () => void;
  onSaveMedia?: () => void;
  onCopyLink: () => void;
  onForward: () => void;
  onSelect: () => void;
  onRecall: () => void;
}) {
  const { message: m, payload, mine } = state;
  const [expanded, setExpanded] = useState(false);
  const containerRef = useRef<HTMLDivElement>(null);
  const [pos, setPos] = useState({ left: state.x, top: state.y });

  useLayoutEffect(() => {
    const el = containerRef.current;
    if (!el) return;
    const rect = el.getBoundingClientRect();
    const pad = 12;
    const vw = window.innerWidth;
    const vh = window.innerHeight;
    let left = state.x;
    let top = state.y;
    if (left + rect.width > vw - pad) left = Math.max(pad, vw - rect.width - pad);
    if (left < pad) left = pad;
    if (top + rect.height > vh - pad) top = Math.max(pad, vh - rect.height - pad);
    if (top < pad) top = pad;
    setPos({ left, top });
  }, [state.x, state.y, expanded]);

  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if (e.key === 'Escape') onClose();
    };
    const onPointerDown = (e: PointerEvent) => {
      if (containerRef.current && !containerRef.current.contains(e.target as Node)) {
        onClose();
      }
    };
    window.addEventListener('keydown', onKey);
    window.addEventListener('pointerdown', onPointerDown, true);
    return () => {
      window.removeEventListener('keydown', onKey);
      window.removeEventListener('pointerdown', onPointerDown, true);
    };
  }, [onClose]);

  const activeNormal = m.status === 'active' || m.status === 'viewed';
  const canEdit = mine && m.burn.mode === 'off' && m.status === 'active' && !!payload;
  const canViewEdits = isAdmin && m.editCount > 0;
  const canCopyText = !!(payload && 'text' in payload && payload.text);
  const canCopyImage =
    m.burn.mode === 'off' &&
    activeNormal &&
    !!payload &&
    (payload.type === 'image' || payload.type === 'album');
  const canSaveMedia =
    m.burn.mode === 'off' &&
    activeNormal &&
    !!payload &&
    (payload.type === 'image' || payload.type === 'video' || payload.type === 'album');
  const canForward = m.burn.mode === 'off' && activeNormal && !!payload;
  const canRecall = mine && m.status === 'active';
  const reactedSet = new Set(m.reactions.filter((r) => r.reacted).map((r) => r.emoji));

  function run(fn: () => void) {
    onClose();
    fn();
  }

  return (
    <div
      ref={containerRef}
      role="menu"
      aria-label="消息操作菜单"
      style={{ left: pos.left, top: pos.top }}
      className="tg-animate-pop fixed z-50 flex flex-col items-start gap-2 select-none"
    >
      {/* Telegram 风格顶部快捷表情回应胶囊栏 */}
      {activeNormal && (
        <div className="tg-dialog-shadow rounded-[24px] border border-border/75 bg-card/98 px-2 py-1.5 backdrop-blur-md">
          <div className="flex items-center gap-0.5">
            {QUICK_REACTIONS.map((emoji) => (
              <button
                key={emoji}
                type="button"
                aria-label={`回应 ${emoji}`}
                onClick={() => run(() => onReact(emoji))}
                className={cn(
                  'grid size-8.5 place-items-center rounded-full text-[19px] transition-transform hover:scale-120 hover:bg-muted/80 active:scale-95',
                  reactedSet.has(emoji) && 'bg-primary/14 ring-1 ring-primary/35',
                )}
              >
                {emoji}
              </button>
            ))}
            <button
              type="button"
              aria-label={expanded ? '收起更多表情' : '展开更多表情'}
              onClick={() => setExpanded((v) => !v)}
              className="grid size-8 place-items-center rounded-full bg-muted/80 text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
            >
              <ChevronDown
                size={15}
                className={cn('transition-transform', expanded && 'rotate-180')}
              />
            </button>
          </div>
          {expanded && (
            <div className="mt-1 flex items-center gap-0.5 border-t border-border/60 pt-1">
              {EXTRA_REACTIONS.map((emoji) => (
                <button
                  key={emoji}
                  type="button"
                  aria-label={`回应 ${emoji}`}
                  onClick={() => run(() => onReact(emoji))}
                  className={cn(
                    'grid size-8.5 place-items-center rounded-full text-[18px] transition-transform hover:scale-120 hover:bg-muted/80 active:scale-95',
                    reactedSet.has(emoji) && 'bg-primary/14 ring-1 ring-primary/35',
                  )}
                >
                  {emoji}
                </button>
              ))}
            </div>
          )}
        </div>
      )}

      {/* 主操作列表 */}
      <div className="tg-dialog-shadow min-w-[210px] overflow-hidden rounded-2xl border border-border/75 bg-card/98 p-1.5 backdrop-blur-md">
        {activeNormal && (
          <MenuAction icon={Reply} label="回复" onClick={() => run(onReply)} />
        )}
        {m.replyCount > 0 && (
          <MenuAction
            icon={MessageSquareReply}
            label={`查看 ${m.replyCount} 条回复`}
            onClick={() => run(onViewReplies)}
          />
        )}
        {activeNormal && m.burn.mode === 'off' && onTogglePin && (
          <MenuAction
            icon={isPinned ? PinOff : Pin}
            label={isPinned ? '取消置顶' : '置顶消息'}
            onClick={() => run(onTogglePin)}
          />
        )}
        {activeNormal && onViewDetails && ('groupId' in m || m.reactions.length > 0) && (
          <MenuAction
            icon={Eye}
            label={'groupId' in m ? '已读与回应详情' : '查看回应详情'}
            onClick={() => run(onViewDetails)}
          />
        )}
        {canEdit && <MenuAction icon={Pencil} label="编辑" onClick={() => run(onEdit)} />}
        {canViewEdits && (
          <MenuAction
            icon={History}
            label={`查看编辑历史（${m.editCount}）`}
            onClick={() => run(onViewEditHistory)}
          />
        )}
        {canCopyText && (
          <MenuAction icon={Copy} label="复制文本" onClick={() => run(onCopyText)} />
        )}
        {canCopyImage && onCopyImage && (
          <MenuAction icon={ImageIcon} label="复制图片" onClick={() => run(onCopyImage)} />
        )}
        {canSaveMedia && onSaveMedia && (
          <MenuAction
            icon={Download}
            label={payload?.type === 'video' ? '保存视频' : '保存原图'}
            onClick={() => run(onSaveMedia)}
          />
        )}
        <MenuAction icon={Link2} label="拷贝消息链接" onClick={() => run(onCopyLink)} />
        {canForward && (
          <MenuAction icon={Forward} label="转发" onClick={() => run(onForward)} />
        )}
        <MenuAction icon={CheckCircle2} label="选择" onClick={() => run(onSelect)} />
        {canRecall && (
          <>
            <div className="my-1 h-px bg-border/70" />
            <MenuAction icon={Undo2} label="撤回" danger onClick={() => run(onRecall)} />
          </>
        )}
      </div>
    </div>
  );
}

function MenuAction({
  icon: Icon,
  label,
  danger = false,
  onClick,
}: {
  icon: typeof Reply;
  label: string;
  danger?: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      role="menuitem"
      onClick={onClick}
      className={cn(
        'flex w-full items-center gap-3 rounded-xl px-3 py-2 text-left text-[13.5px] font-medium transition-colors',
        danger
          ? 'text-destructive hover:bg-destructive/10'
          : 'text-foreground hover:bg-muted/85',
      )}
    >
      <Icon
        size={16.5}
        strokeWidth={1.9}
        className={danger ? 'text-destructive' : 'text-muted-foreground'}
      />
      <span>{label}</span>
    </button>
  );
}

export function EditHistoryModal({
  hub,
  message,
  currentPayload,
  close,
}: {
  hub: Hub;
  message: Message;
  currentPayload?: Payload;
  close: () => void;
}) {
  const [items, setItems] = useState<
    Array<{ version: number; editedAt: string; payload: Payload | null }>
  >();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const req =
      'groupId' in message
        ? hub.chat.groups.groupMessageEditHistory(message)
        : hub.chat.editHistory(message);
    req
      .then((res) => {
        if (active) setItems(res);
      })
      .catch((e) => {
        if (active) setError(explain(e));
      });
    return () => {
      active = false;
    };
  }, [hub, message]);

  return (
    <Panel
      title="消息编辑历史"
      hint={`仅管理员可见 · 共编辑 ${message.editCount} 次（端到端本地解密）`}
      close={close}
    >
      <div className="max-h-[55dvh] space-y-3 overflow-y-auto overscroll-contain pr-0.5">
        {error && (
          <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        )}
        {!items && !error && (
          <p role="status" className="py-8 text-center text-sm text-muted-foreground">
            正在解密历史版本…
          </p>
        )}
        {items?.map((item) => (
          <div
            key={item.version}
            className="space-y-1.5 rounded-2xl border border-border/75 bg-surface/70 p-3.5"
          >
            <div className="flex items-center justify-between gap-2 text-xs text-muted-foreground">
              <span className="font-medium text-foreground">
                {item.version === 1 ? '原始版本' : `第 ${item.version} 版（编辑前）`}
              </span>
              <span className="tabular-nums">修改于 {formatDateTime(item.editedAt)}</span>
            </div>
            {item.payload ? (
              <div className="text-sm text-foreground">
                <Content payload={item.payload} />
              </div>
            ) : (
              <p className="text-xs italic text-muted-foreground">
                本机缺少该版本的端到端会话密钥，无法解密此历史版本。
              </p>
            )}
          </div>
        ))}
        {items && (
          <div className="space-y-1.5 rounded-2xl border border-primary/30 bg-accent/45 p-3.5">
            <div className="flex items-center justify-between gap-2 text-xs">
              <span className="font-semibold text-primary">当前版本</span>
              {message.editedAt && (
                <span className="tabular-nums text-muted-foreground">
                  {formatDateTime(message.editedAt)}
                </span>
              )}
            </div>
            {currentPayload ? (
              <div className="text-sm text-foreground">
                <Content payload={currentPayload} />
              </div>
            ) : (
              <p className="text-xs italic text-muted-foreground">当前内容未解密</p>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

export interface ForwardItem {
  payload: Payload;
  senderId: string;
  senderName: string;
}

export function ForwardModal({
  hub,
  rooms,
  selfRole,
  permissions,
  items,
  close,
}: {
  hub: Hub;
  rooms: Room[];
  selfRole: UserRole;
  permissions: MemberPermissions;
  items: ForwardItem[];
  close: () => void;
}) {
  const [filter, setFilter] = useState('');
  const [hideSender, setHideSender] = useState(false);
  const [comment, setComment] = useState('');
  const [busyId, setBusyId] = useState('');
  const [error, setError] = useState('');

  const allowedRooms = rooms.filter((r) => {
    if (r.group || r.saved || selfRole === 'admin') return true;
    if (r.peerRole === 'admin') return permissions.allowMemberAdminChat;
    return permissions.allowMemberPrivateChat;
  });
  const term = filter.trim().toLowerCase();
  const list = allowedRooms.filter((r) => !term || r.name.toLowerCase().includes(term));

  async function sendClean(target: Room, payload: Payload) {
    if (target.group) {
      await hub.chat.groups.sendGroupMessage({
        groupId: target.id,
        senderDeviceId: hub.chat.deviceId,
        payload,
      });
    } else {
      await hub.chat.send(target.id, payload);
    }
  }

  async function forwardTo(target: Room) {
    if (busyId) return;
    setBusyId(roomKey(target));
    setError('');
    try {
      for (const item of items) {
        const p = item.payload;
        const origin = hideSender
          ? undefined
          : (p.forwardedFrom ?? { senderId: item.senderId, senderName: item.senderName });
        // 转发去除原会话引用上下文与 @提及，保留核心内容与可选转发来源标头
        let clean: Payload;
        if (p.type === 'text') {
          clean = { type: 'text', text: p.text, ...(origin ? { forwardedFrom: origin } : {}) };
        } else if (p.type === 'image') {
          clean = {
            type: 'image',
            attachment: p.attachment,
            ...(p.text ? { text: p.text } : {}),
            ...(origin ? { forwardedFrom: origin } : {}),
          };
        } else if (p.type === 'video') {
          clean = {
            type: 'video',
            attachment: p.attachment,
            ...(p.text ? { text: p.text } : {}),
            ...(origin ? { forwardedFrom: origin } : {}),
          };
        } else if (p.type === 'album') {
          clean = {
            type: 'album',
            attachments: p.attachments,
            ...(p.text ? { text: p.text } : {}),
            ...(origin ? { forwardedFrom: origin } : {}),
          };
        } else if (p.type === 'file') {
          clean = {
            type: 'file',
            attachment: p.attachment,
            ...(p.text ? { text: p.text } : {}),
            ...(origin ? { forwardedFrom: origin } : {}),
          };
        } else {
          clean = {
            type: 'voice',
            attachment: p.attachment,
            ...(p.waveform ? { waveform: p.waveform } : {}),
            ...(origin ? { forwardedFrom: origin } : {}),
          };
        }
        await sendClean(target, clean);
      }
      const note = comment.trim();
      if (note) {
        await sendClean(target, { type: 'text', text: note });
      }
      hub.notify(`已转发 ${items.length} 条消息到「${target.name}」`);
      hub.refresh();
      close();
    } catch (e) {
      setError(explain(e));
      setBusyId('');
    }
  }

  return (
    <Panel title={`转发消息（${items.length} 条）`} hint="选择目标会话或群聊" close={close}>
      <div className="space-y-2.5">
        <div className="flex items-center gap-2 rounded-full bg-muted/85 px-3.5 text-muted-foreground focus-within:bg-card focus-within:ring-2 focus-within:ring-primary/20">
          <Search size={15} />
          <input
            type="text"
            aria-label="筛选目标会话"
            placeholder="搜索群聊或联系人…"
            value={filter}
            onChange={(e) => setFilter(e.target.value)}
            className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
          />
          {filter && (
            <button
              type="button"
              aria-label="清除搜索"
              onClick={() => setFilter('')}
              className="grid size-6 place-items-center rounded-full hover:bg-muted"
            >
              <X size={13} />
            </button>
          )}
        </div>
        <div className="flex flex-col gap-2 rounded-2xl border border-border/70 bg-muted/35 p-2.5">
          <Input
            aria-label="转发附言"
            maxLength={500}
            placeholder="附带一条说明消息（可选）…"
            value={comment}
            onChange={(e) => setComment(e.target.value)}
            className="h-8.5 rounded-xl bg-card text-xs"
          />
          <label className="flex cursor-pointer items-center gap-2 px-0.5 text-xs text-muted-foreground">
            <input
              type="checkbox"
              checked={hideSender}
              onChange={(e) => setHideSender(e.target.checked)}
              className="size-3.5 accent-primary"
            />
            <span>隐藏原发送者名称（不显示「转发自」）</span>
          </label>
        </div>
      </div>
      {error && (
        <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
          {error}
        </p>
      )}
      <div className="max-h-[42dvh] space-y-1 overflow-y-auto overscroll-contain">
        {list.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">没有可转发的目标会话</p>
        ) : (
          list.map((r) => {
            const key = roomKey(r);
            return (
              <button
                key={key}
                type="button"
                disabled={!!busyId}
                onClick={() => void forwardTo(r)}
                className="flex min-h-12 w-full items-center gap-3 rounded-2xl px-2.5 py-2 text-left transition-colors hover:bg-muted/80 disabled:opacity-50"
              >
                {r.saved ? (
                  <span className="grid size-9 shrink-0 place-items-center rounded-full bg-gradient-to-br from-sky-500 to-blue-600 text-white">
                    <Bookmark size={16} />
                  </span>
                ) : (
                  <EntityAvatar
                    seed={r.id}
                    name={r.name}
                    avatarId={r.avatarId}
                    group={r.group}
                    size="sm"
                  />
                )}
                <span className="min-w-0 flex-1">
                  <span className="block truncate text-sm font-medium">{r.name}</span>
                  <span className="block text-xs text-muted-foreground">
                    {busyId === key
                      ? '正在加密转发…'
                      : r.saved
                        ? '收藏夹'
                        : r.group
                          ? '群聊'
                          : '私聊'}
                  </span>
                </span>
              </button>
            );
          })
        )}
      </div>
    </Panel>
  );
}

export function RepliesModal({
  target,
  targetPayload,
  replies,
  resolvedPayloads,
  nameOf,
  avatarOf,
  onJump,
  close,
}: {
  target: Message;
  targetPayload?: Payload;
  replies: Message[];
  resolvedPayloads: Map<string, Payload>;
  nameOf: (userId: string) => string;
  avatarOf: (userId: string) => string | null;
  onJump: (id: string) => void;
  close: () => void;
}) {
  return (
    <Panel title={`全部回复（${replies.length}）`} close={close}>
      <div className="space-y-3">
        <div className="rounded-xl border-l-[3px] border-primary bg-accent/55 px-3 py-2 text-xs">
          <p className="font-semibold text-primary">{nameOf(target.senderId)}</p>
          <p className="mt-0.5 truncate text-muted-foreground">{payloadPreview(targetPayload)}</p>
        </div>
        <div className="max-h-[45dvh] space-y-2 overflow-y-auto overscroll-contain">
          {replies.length === 0 ? (
            <p className="py-6 text-center text-sm text-muted-foreground">
              回复消息尚未加载，请先向上滚动加载更早历史。
            </p>
          ) : (
            replies.map((r) => {
              const sender = nameOf(r.senderId);
              return (
                <button
                  key={r.id}
                  type="button"
                  onClick={() => {
                    close();
                    onJump(r.id);
                  }}
                  className="flex w-full items-start gap-2.5 rounded-2xl border border-border/70 bg-surface/65 p-3 text-left transition-colors hover:bg-muted/80"
                >
                  <EntityAvatar
                    seed={r.senderId}
                    name={sender}
                    avatarId={avatarOf(r.senderId)}
                    size="xs"
                    className="mt-0.5"
                  />
                  <div className="min-w-0 flex-1">
                    <div className="flex items-center justify-between gap-2 text-xs">
                      <span className="font-medium text-foreground">{sender}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {formatDateTime(r.createdAt)}
                      </span>
                    </div>
                    <p className="mt-1 line-clamp-2 text-sm text-foreground/90">
                      {payloadPreview(resolvedPayloads.get(r.id))}
                    </p>
                  </div>
                </button>
              );
            })
          )}
        </div>
        <div className="flex justify-end">
          <Button variant="outline" className="h-9 rounded-xl text-xs" onClick={close}>
            关闭
          </Button>
        </div>
      </div>
    </Panel>
  );
}

/**
 * 全部置顶消息列表弹窗：一览所有置顶摘要、一键定位上下文或单条取消置顶
 */
export function PinnedMessagesModal({
  pins,
  messages,
  resolvedPayloads,
  nameOf,
  onJump,
  onUnpin,
  close,
}: {
  pins: PinnedMessageInfo[];
  messages: Message[];
  resolvedPayloads: Map<string, Payload>;
  nameOf: (userId: string) => string;
  onJump: (id: string) => void;
  onUnpin: (messageId: string) => void;
  close: () => void;
}) {
  const msgMap = new Map(messages.map((m) => [m.id, m]));
  return (
    <Panel title={`置顶消息（${pins.length}）`} hint="点击任意置顶消息可自动定位到原上下文" close={close}>
      <div className="max-h-[55dvh] space-y-2 overflow-y-auto overscroll-contain">
        {pins.length === 0 ? (
          <p className="py-8 text-center text-sm text-muted-foreground">当前没有置顶消息</p>
        ) : (
          pins.map((pin) => {
            const msg = msgMap.get(pin.messageId);
            const preview = payloadPreview(resolvedPayloads.get(pin.messageId));
            return (
              <div
                key={pin.messageId}
                className="flex items-start gap-2 rounded-2xl border border-border/75 bg-surface/75 p-3 transition-colors hover:bg-muted/60"
              >
                <button
                  type="button"
                  onClick={() => {
                    close();
                    onJump(pin.messageId);
                  }}
                  className="min-w-0 flex-1 text-left"
                >
                  <div className="flex items-center gap-1.5 text-xs">
                    <Pin size={12} className="shrink-0 text-primary" />
                    <span className="truncate font-semibold text-foreground">
                      {msg ? nameOf(msg.senderId) : '历史消息'}
                    </span>
                    <span className="ml-auto shrink-0 text-[11px] tabular-nums text-muted-foreground">
                      置顶于 {formatDateTime(pin.pinnedAt)}
                    </span>
                  </div>
                  <p className="mt-1 line-clamp-2 text-[13px] text-muted-foreground">{preview}</p>
                </button>
                <div className="flex shrink-0 items-center gap-0.5">
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="定位到原消息"
                    title="定位到原消息"
                    className="size-7.5 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-primary"
                    onClick={() => {
                      close();
                      onJump(pin.messageId);
                    }}
                  >
                    <CornerUpRight size={14.5} />
                  </Button>
                  <Button
                    type="button"
                    variant="ghost"
                    aria-label="取消置顶"
                    title="取消置顶"
                    className="size-7.5 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-destructive"
                    onClick={() => onUnpin(pin.messageId)}
                  >
                    <PinOff size={14.5} />
                  </Button>
                </div>
              </div>
            );
          })
        )}
      </div>
    </Panel>
  );
}

/**
 * 群聊已读成员名单 + 表情回应者详情弹窗
 */
export function MessageInfoModal({
  message,
  close,
}: {
  message: Message;
  close: () => void;
}) {
  const isGroup = 'groupId' in message;
  const [readers, setReaders] = useState<MessageReaderInfo[]>();
  const [reactions, setReactions] = useState<ReactionDetailItem[]>();
  const [error, setError] = useState('');

  useEffect(() => {
    let active = true;
    const reqs = isGroup
      ? Promise.all([
          api.groupMessageReaders(message.groupId, message.id),
          api.groupMessageReactionDetails(message.groupId, message.id),
        ]).then(([r1, r2]) => {
          if (!active) return;
          setReaders(r1.readers);
          setReactions(r2.reactions);
        })
      : api.messageReactionDetails(message.id).then((r2) => {
          if (!active) return;
          setReaders([]);
          setReactions(r2.reactions);
        });
    void reqs.catch((e) => {
      if (active) setError(explain(e));
    });
    return () => {
      active = false;
    };
  }, [isGroup, message]);

  return (
    <Panel title={isGroup ? '消息已读与回应详情' : '表情回应详情'} close={close}>
      <div className="max-h-[55dvh] space-y-4 overflow-y-auto overscroll-contain">
        {error && (
          <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
            {error}
          </p>
        )}
        {!reactions && !error && (
          <p role="status" className="py-6 text-center text-sm text-muted-foreground">
            正在加载详情…
          </p>
        )}

        {isGroup && readers && (
          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-muted-foreground">
              已读成员（{readers.length}）
            </h4>
            {readers.length === 0 ? (
              <p className="rounded-xl bg-muted/45 px-3 py-2.5 text-xs text-muted-foreground">
                暂无其他成员标记已读
              </p>
            ) : (
              <ul className="space-y-1">
                {readers.map((r) => {
                  const label = userDisplayName(r);
                  return (
                    <li
                      key={r.userId}
                      className="flex items-center gap-2.5 rounded-xl bg-muted/35 px-2.5 py-2"
                    >
                      <EntityAvatar seed={r.userId} name={label} avatarId={r.avatarId} size="xs" />
                      <span className="min-w-0 flex-1 truncate text-sm font-medium">{label}</span>
                      <span className="shrink-0 text-[11px] tabular-nums text-muted-foreground">
                        {formatDateTime(r.readAt)}
                      </span>
                    </li>
                  );
                })}
              </ul>
            )}
          </div>
        )}

        {reactions && (
          <div className="space-y-2">
            <h4 className="text-xs font-semibold text-muted-foreground">
              表情回应（{reactions.reduce((acc, item) => acc + item.users.length, 0)}）
            </h4>
            {reactions.length === 0 ? (
              <p className="rounded-xl bg-muted/45 px-3 py-2.5 text-xs text-muted-foreground">
                暂无表情回应
              </p>
            ) : (
              <div className="space-y-2">
                {reactions.map((item) => (
                  <div
                    key={item.emoji}
                    className="rounded-xl border border-border/70 bg-muted/25 p-2.5"
                  >
                    <div className="mb-1.5 flex items-center gap-1.5 text-xs font-semibold">
                      <span className="text-base">{item.emoji}</span>
                      <span className="tabular-nums text-muted-foreground">
                        {item.users.length} 人
                      </span>
                    </div>
                    <div className="flex flex-wrap gap-1.5">
                      {item.users.map((u) => {
                        const label = userDisplayName(u);
                        return (
                          <span
                            key={u.userId}
                            className="inline-flex items-center gap-1.5 rounded-full border border-border/60 bg-card px-2 py-0.5 text-xs"
                          >
                            <EntityAvatar
                              seed={u.userId}
                              name={label}
                              avatarId={u.avatarId}
                              size="xs"
                              className="size-4 text-[9px]"
                            />
                            <span>{label}</span>
                          </span>
                        );
                      })}
                    </div>
                  </div>
                ))}
              </div>
            )}
          </div>
        )}
      </div>
    </Panel>
  );
}

/**
 * 点击聊天消息头像/昵称弹出的个人名片卡片
 */
export function UserProfileModal({
  profile,
  isSelf,
  online,
  trustState = 'unverified',
  canDirect,
  onStartDirect,
  onVerify,
  close,
}: {
  profile: {
    id: string;
    username: string;
    displayName: string | null;
    bio: string | null;
    avatarId: string | null;
    role: UserRole;
  };
  isSelf: boolean;
  online: boolean;
  trustState?: UserTrustState;
  canDirect: boolean;
  onStartDirect: () => void;
  onVerify: () => void;
  close: () => void;
}) {
  const label = userDisplayName(profile);
  return (
    <Panel title="用户资料" close={close}>
      <div className="flex flex-col items-center text-center">
        <div className="relative">
          <EntityAvatar seed={profile.id} name={label} avatarId={profile.avatarId} size="xl" />
          {online && !isSelf && (
            <span
              aria-label="在线"
              className="absolute right-0.5 bottom-0.5 size-3.5 rounded-full bg-emerald-500 ring-2 ring-card"
            />
          )}
        </div>
        <div className="mt-3 flex flex-wrap items-center justify-center gap-1.5">
          <h4 className="text-base font-semibold">{label}</h4>
          {profile.role === 'admin' && (
            <span className="rounded bg-accent px-1.5 py-0.5 text-[10px] font-medium text-accent-foreground">
              管理员
            </span>
          )}
          {!isSelf && trustState === 'verified' && (
            <span className="inline-flex items-center gap-0.5 rounded bg-emerald-500/14 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:text-emerald-300">
              <ShieldCheck size={11} />
              已核验
            </span>
          )}
          {!isSelf && trustState === 'changed' && (
            <span className="rounded bg-amber-500/16 px-1.5 py-0.5 text-[10px] font-semibold text-amber-700 dark:text-amber-300">
              公钥已变更
            </span>
          )}
        </div>
        <p className="mt-0.5 text-xs text-muted-foreground">
          @{profile.username}
          {!isSelf && (online ? ' · 在线' : ' · 离线')}
        </p>
        {profile.bio && (
          <p className="mt-3 w-full rounded-xl bg-muted/50 px-3.5 py-2.5 text-left text-xs leading-relaxed text-muted-foreground">
            {profile.bio}
          </p>
        )}
        {!isSelf && (
          <div className="mt-4 flex w-full gap-2">
            {canDirect && (
              <Button
                className="h-9.5 flex-1 rounded-xl text-xs"
                onClick={() => {
                  close();
                  onStartDirect();
                }}
              >
                <MessageCircle size={15} />
                发起私聊
              </Button>
            )}
            <Button
              variant="outline"
              className="h-9.5 flex-1 rounded-xl text-xs"
              onClick={() => {
                close();
                onVerify();
              }}
            >
              <ShieldCheck size={15} />
              核验安全码
            </Button>
          </div>
        )}
      </div>
    </Panel>
  );
}
