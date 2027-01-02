import { useEffect, useRef, useState, memo } from 'react';
import {
  Check,
  CheckCheck,
  CornerDownRight,
  Ellipsis,
  Eye,
  Flame,
  Forward,
  Reply,
  RotateCcw,
  Timer,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EntityAvatar, senderNameColor } from '@/components/ui/entity-avatar';
import { ApiError } from '@/core/api';
import { GroupError } from '@/core/megolm';
import type { Payload } from '@/core/messaging';
import { scheduleExpiry } from '@/core/policy';
import { explain, formatDateTime } from '@/lib/account';
import { cn } from '@/lib/utils';
import { Panel } from './Panel';
import { Content, type ConversationGallery } from './Media';
import { canInlineMeta } from './Markdown';
import { burnLabel } from './Options';
import { deadline, type Hub, type Message } from './model';

function shortTime(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

type Props = {
  hub: Hub;
  m: Message;
  mine: boolean;
  name: string;
  avatarId?: string | null;
  showSender: boolean;
  showAvatar: boolean;
  reserveAvatar: boolean;
  groupedTop: boolean;
  groupedBottom: boolean;
  initial?: Payload;
  revision: number;
  currentRoomKey?: string;
  gallery?: ConversationGallery;
  highlighted?: boolean;
  searchMatch?: boolean;
  highlightTerm?: string;
  selecting?: boolean;
  selected?: boolean;
  gone: (id: string, status?: 'destroyed' | 'recalled') => void;
  reload: () => void;
  onResolved?: (id: string, payload: Payload) => void;
  onOpenMenu: (x: number, y: number, payload?: Payload) => void;
  onQuickReply: (payload?: Payload) => void;
  onReact: (emoji: string) => void;
  onJumpTo: (id: string) => void;
  onViewReplies: (payload?: Payload) => void;
  onViewDetails?: () => void;
  onOpenProfile?: (userId: string) => void;
  onToggleSelect: (shiftKey: boolean) => void;
};

type Phase = 'closed' | 'preparing' | 'media' | 'confirming' | 'visible' | 'failed';

export const MessageBubble = memo(function MessageBubble({
  hub,
  m,
  mine,
  name,
  avatarId,
  showSender,
  showAvatar,
  reserveAvatar,
  groupedTop,
  groupedBottom,
  initial,
  revision,
  currentRoomKey,
  gallery,
  highlighted = false,
  searchMatch = false,
  highlightTerm = '',
  selecting = false,
  selected = false,
  gone,
  reload,
  onResolved,
  onOpenMenu,
  onQuickReply,
  onReact,
  onJumpTo,
  onViewReplies,
  onViewDetails,
  onOpenProfile,
  onToggleSelect,
}: Props) {
  const { chat } = hub,
    { id, burn } = m,
    group = 'groupId' in m;
  const [payload, set] = useState(initial),
    [failed, fail] = useState(false),
    [busy, wait] = useState(false),
    [phase, show] = useState<Phase>('closed'),
    [error, report] = useState(''),
    [attempt, retry] = useState(0),
    [expandedLong, setExpandedLong] = useState(false);
  const generation = useRef(0),
    viewing = useRef(false),
    confirming = useRef(false),
    lastEdit = useRef(m.editCount),
    hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  // 移动端左滑气泡快速回复手势
  const touchStart = useRef<{ x: number; y: number } | null>(null);
  const [swipeX, setSwipeX] = useState(0);
  const end = group ? chat.groups.deadline(id) : chat.deadline(id);
  const limit = Math.min(deadline(m), end ?? Infinity);

  function destroy() {
    viewing.current = false;
    gone(id, 'destroyed');
    void (group ? chat.groups.destroyGroupMessage(m.groupId, id) : chat.destroy(id)).catch((e) => {
      if (!(e instanceof ApiError && e.code === 'MESSAGE_GONE'))
        hub.notify('销毁请求失败：' + explain(e));
    });
  }
  function cancel() {
    generation.current++;
    if (viewing.current && burn.mode === 'view_once') destroy();
    viewing.current = false;
  }
  function close() {
    cancel();
    show('closed');
    set(undefined);
  }
  useEffect(
    () => () => {
      clearTimeout(hold.current);
      cancel();
    },
    [],
  );
  useEffect(() => {
    if (!Number.isFinite(limit) || end === limit) return;
    return scheduleExpiry(limit, () => gone(id, 'destroyed'));
  }, [limit, end]);

  // 编辑版本号递增时清空已缓存密文解码结果，触发重新解密最新内容
  useEffect(() => {
    if (m.editCount !== lastEdit.current) {
      lastEdit.current = m.editCount;
      set(initial);
    } else if (initial && initial !== payload) {
      set(initial);
    }
  }, [m.editCount, initial]);

  useEffect(() => {
    if (burn.mode !== 'off' || initial || payload) return;
    let active = true;
    fail(false);
    const read = group ? chat.groups.decryptGroupMessage(m) : chat.receive(m);
    void read.then(
      (result) => {
        if (!active) return;
        if (result) {
          set(result);
          onResolved?.(id, result);
        } else fail(true);
      },
      () => {
        if (active) fail(true);
      },
    );
    return () => {
      active = false;
    };
  }, [attempt, revision, initial, payload, m.editCount]);

  async function sync() {
    wait(true);
    try {
      if (group) await chat.groups.syncGroupSessionKeys(m.groupId);
      retry((n) => n + 1);
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      wait(false);
    }
  }
  function unavailable() {
    gone(id, 'destroyed');
    hub.notify('已销毁或已过期');
    reload();
  }
  function failure(e: unknown) {
    if ((e instanceof ApiError || e instanceof GroupError) && e.code === 'MESSAGE_GONE') {
      unavailable();
      return;
    }
    report(explain(e));
    show('failed');
  }
  async function confirm(token: number) {
    if (generation.current !== token || confirming.current || viewing.current) return;
    confirming.current = true;
    show('confirming');
    try {
      const until = group ? await chat.groups.confirmGroupMessage(m) : await chat.confirm(m);
      if (generation.current !== token) {
        if (until !== null && burn.mode === 'view_once') destroy();
        return;
      }
      if (until === null || until <= Date.now()) return unavailable();
      viewing.current = true;
      show('visible');
    } catch (e) {
      if (generation.current === token) failure(e);
    } finally {
      confirming.current = false;
      wait(false);
    }
  }
  async function prepare() {
    const token = ++generation.current;
    set(undefined);
    show('preparing');
    try {
      if (group && phase === 'failed') await chat.groups.syncGroupSessionKeys(m.groupId);
      if (generation.current !== token) return;
      const result = group ? await chat.groups.decryptGroupMessage(m) : await chat.prepare(m);
      if (generation.current !== token) return;
      if (!result) return unavailable();
      set(result);
      if (result.type === 'text') await confirm(token);
      else show('media');
    } catch (e) {
      if (generation.current === token) failure(e);
    }
  }

  const body = initial ?? payload;
  const token = generation.current;
  const timed =
    burn.mode === 'seconds' && Number.isFinite(limit) && (end !== null || !!m.revealedAt);
  const isMedia =
    burn.mode === 'off' &&
    body &&
    (body.type === 'image' || body.type === 'video' || body.type === 'album');
  const replyQuote = burn.mode === 'off' ? body?.replyTo : undefined;
  const forwardedFrom = burn.mode === 'off' ? body?.forwardedFrom : undefined;
  const audioMeta = { roomKey: currentRoomKey, messageId: m.id, senderName: name };
  const isLongText =
    burn.mode === 'off' &&
    body?.type === 'text' &&
    (body.text.length > 1000 || body.text.split('\n').length > 16);
  const inlineMeta =
    burn.mode === 'off' && !isLongText && body?.type === 'text' && canInlineMeta(body.text);

  const metaContent = (
    <span
      className={cn(
        'inline-flex items-center gap-1.5 text-[11px] leading-none tabular-nums select-none',
        mine ? 'text-[var(--bubble-out-meta)]' : 'text-[var(--bubble-in-meta)]',
      )}
    >
      {m.replyCount > 0 && (
        <button
          type="button"
          title={`查看 ${m.replyCount} 条回复`}
          onClick={(e) => {
            e.stopPropagation();
            onViewReplies(body);
          }}
          className="inline-flex items-center gap-0.5 rounded px-1 py-0.5 transition-colors hover:bg-black/10 dark:hover:bg-white/10"
        >
          <CornerDownRight size={11} />
          <span>{m.replyCount}</span>
        </button>
      )}
      {m.editCount > 0 && (
        <span
          title={m.editedAt ? `编辑于 ${formatDateTime(m.editedAt)}` : '已编辑'}
          className="italic opacity-90"
        >
          已编辑
        </span>
      )}
      {m.expiresAt && (
        <span
          title={`将于 ${formatDateTime(m.expiresAt)} 自动删除`}
          className="inline-flex items-center"
        >
          <Timer size={11} />
        </span>
      )}
      {group && onViewDetails ? (
        <button
          type="button"
          title={`已有 ${m.readCount} 人查看（点击查看已读名单）`}
          aria-label={`已查看 ${m.readCount} 人`}
          onClick={(e) => {
            e.stopPropagation();
            onViewDetails();
          }}
          className="inline-flex items-center gap-0.5 rounded px-0.5 transition-colors hover:bg-black/10 dark:hover:bg-white/10"
        >
          <Eye size={12} strokeWidth={2} aria-hidden="true" />
          <span>{m.readCount}</span>
        </button>
      ) : (
        <span
          title={`已有 ${m.readCount} 人查看`}
          aria-label={`已查看 ${m.readCount} 人`}
          className="inline-flex items-center gap-0.5"
        >
          <Eye size={12} strokeWidth={2} aria-hidden="true" />
          <span>{m.readCount}</span>
        </span>
      )}
      <time dateTime={m.createdAt} title={formatDateTime(m.createdAt)}>
        {shortTime(m.createdAt)}
      </time>
      {mine &&
        (m.readCount >= 2 ? (
          <span
            title="已有他人查看"
            aria-label="已有他人查看"
            className="inline-flex items-center"
          >
            <CheckCheck size={13.5} strokeWidth={2.3} aria-hidden="true" />
          </span>
        ) : (
          <span title="发送成功" aria-label="发送成功" className="inline-flex items-center">
            <Check size={12.5} strokeWidth={2.4} aria-hidden="true" />
          </span>
        ))}
    </span>
  );

  const showTail = !groupedBottom;

  // Telegram 风格连续气泡动态圆角（组末贴头像一角直角衔接曲线小角）
  const bubbleRadius = mine
    ? cn(
        'rounded-[16px]',
        groupedTop && 'rounded-tr-[6px]',
        showTail ? 'rounded-br-none' : 'rounded-br-[6px]',
      )
    : cn(
        'rounded-[16px]',
        groupedTop && 'rounded-tl-[6px]',
        showTail ? 'rounded-bl-none' : 'rounded-bl-[6px]',
      );

  const openMenuAtElement = (el: HTMLElement) => {
    const rect = el.getBoundingClientRect();
    onOpenMenu(mine ? rect.left - 180 : rect.right + 6, rect.top - 52, body);
  };

  return (
    <article
      data-message-id={m.id}
      onClick={selecting ? (e) => onToggleSelect(e.shiftKey) : undefined}
      className={cn(
        'group relative flex min-w-0 flex-col rounded-2xl px-1 py-0.5 transition-colors',
        groupedTop ? 'mt-[3px]' : 'mt-3',
        highlighted && 'bg-primary/14 ring-2 ring-primary/35',
        !highlighted && searchMatch && 'bg-amber-400/14 ring-1 ring-amber-400/40',
        selecting && 'cursor-pointer hover:bg-primary/6',
        selected && 'bg-primary/10',
      )}
    >
      {/* 气泡主行：头像始终与气泡底边小角对齐，不受下方表情回应高度影响 */}
      <div className={cn('flex min-w-0 items-end gap-2.5', mine ? 'justify-end' : 'justify-start')}>
        {/* 多选勾选框 */}
        {selecting && (
          <span
            aria-hidden="true"
            className={cn(
              'mb-1.5 grid size-5 shrink-0 place-items-center rounded-full border-2 transition-colors',
              selected
                ? 'border-primary bg-primary text-primary-foreground'
                : 'border-muted-foreground/50 bg-card',
            )}
          >
            {selected && <Check size={12} strokeWidth={3} />}
          </span>
        )}

        {/* 对方头像（私聊与群聊均展示，按 TG 风格贴底对齐，点击弹出名片） */}
        {!mine && reserveAvatar && (
          <div className="w-8 shrink-0">
            {showAvatar && (
              <button
                type="button"
                aria-label={`查看 ${name} 的资料`}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenProfile?.(m.senderId);
                }}
                className="block rounded-full transition-transform hover:scale-105"
              >
                <EntityAvatar seed={m.senderId} name={name} avatarId={avatarId} size="xs" />
              </button>
            )}
          </div>
        )}

        {/* 己方消息左侧悬浮操作（快捷回复 + 更多菜单） */}
        {mine && !selecting && (
          <div className="hidden shrink-0 items-center gap-1 md:flex md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:focus-within:opacity-100">
            <Button
              type="button"
              variant="ghost"
              aria-label="回复消息"
              title="回复消息"
              className="size-7 min-h-0 min-w-0 rounded-full bg-card/85 p-0 text-muted-foreground shadow-xs backdrop-blur-sm hover:text-primary"
              onClick={() => onQuickReply(body)}
            >
              <Reply size={14} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-label="更多消息操作"
              title="更多操作（右键气泡亦可打开）"
              className="size-7 min-h-0 min-w-0 rounded-full bg-card/85 p-0 text-muted-foreground shadow-xs backdrop-blur-sm hover:text-foreground"
              onClick={(e) => openMenuAtElement(e.currentTarget)}
            >
              <Ellipsis size={14} />
            </Button>
          </div>
        )}

        {/* 气泡本体 + Telegram 曲线小角（支持移动端左滑快捷回复） */}
        <div
          style={swipeX < 0 ? { transform: `translateX(${swipeX}px)` } : undefined}
          className={cn(
            'relative flow-root max-w-[82%] min-w-0 leading-[1.48] transition-transform duration-150 md:max-w-[min(80%,34rem)]',
            bubbleRadius,
            mine ? 'tg-bubble-out' : 'tg-bubble-in',
            isMedia ? 'p-1.5' : 'px-3.5 py-2',
          )}
          onTouchStart={(e) => {
            if (selecting || m.burn.mode !== 'off') return;
            const t = e.touches[0];
            if (t) touchStart.current = { x: t.clientX, y: t.clientY };
          }}
          onTouchMove={(e) => {
            if (!touchStart.current) return;
            const t = e.touches[0];
            if (!t) return;
            const dx = t.clientX - touchStart.current.x;
            const dy = Math.abs(t.clientY - touchStart.current.y);
            if (dy > 24 && swipeX === 0) {
              touchStart.current = null;
              return;
            }
            if (dx < -8) {
              clearTimeout(hold.current);
              setSwipeX(Math.max(-56, dx));
            }
          }}
          onTouchEnd={() => {
            if (swipeX <= -44) onQuickReply(body);
            touchStart.current = null;
            setSwipeX(0);
          }}
          onDoubleClick={(e) => {
            if (selecting || m.burn.mode !== 'off') return;
            const target = e.target as HTMLElement | null;
            if (target?.closest('a, button, [data-spoiler], pre, code, video, audio')) return;
            onQuickReply(body);
          }}
          onContextMenu={(e) => {
            if (selecting) return;
            e.preventDefault();
            onOpenMenu(e.clientX, e.clientY, body);
          }}
          onPointerDown={(e) => {
            if (selecting || e.pointerType !== 'touch') return;
            const { clientX, clientY } = e;
            hold.current = setTimeout(() => onOpenMenu(clientX, clientY, body), 500);
          }}
          onPointerCancel={() => clearTimeout(hold.current)}
          onPointerMove={() => clearTimeout(hold.current)}
          onPointerUp={() => clearTimeout(hold.current)}
        >
          {/* Telegram 风格指向头像的曲线小角 */}
          {showTail && (
            <svg
              viewBox="0 0 9 18"
              aria-hidden="true"
              className={cn(
                'pointer-events-none absolute bottom-0 z-[1] h-[18px] w-[9px]',
                mine
                  ? '-right-[8px] -scale-x-100 text-[var(--bubble-out)]'
                  : '-left-[8px] text-[var(--bubble-in)]',
              )}
            >
              <path fill="currentColor" d="M9 0V18H0C4.6 18 9 12.6 9 0Z" />
            </svg>
          )}
          {showSender && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onOpenProfile?.(m.senderId);
              }}
              className={cn(
                'mb-1 block max-w-full truncate text-left text-[13px] font-semibold hover:underline',
                isMedia && 'px-2 pt-1',
                senderNameColor(m.senderId),
              )}
            >
              {name}
            </button>
          )}

          {/* 转发来源标头（Telegram 风格） */}
          {forwardedFrom && (
            <div
              className={cn(
                'mb-1 flex items-center gap-1 text-[12px] font-medium',
                isMedia && 'px-2 pt-1',
                mine ? 'text-white/85' : 'text-primary',
              )}
            >
              <Forward size={12} className="shrink-0" />
              <span className="truncate">转发自 {forwardedFrom.senderName}</span>
            </div>
          )}

          {/* 引用回复卡片（Telegram 风格彩色竖条） */}
          {replyQuote && (
            <button
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onJumpTo(replyQuote.id);
              }}
              className={cn(
                'mb-1.5 block w-full max-w-full rounded-lg border-l-[3px] px-2.5 py-1 text-left transition-opacity hover:opacity-85',
                isMedia && 'mx-1 w-[calc(100%-0.5rem)]',
                mine
                  ? 'border-white/75 bg-white/14 text-white'
                  : 'border-primary bg-primary/8 text-foreground',
              )}
            >
              <span
                className={cn(
                  'block truncate text-[12px] font-semibold',
                  mine ? 'text-white' : senderNameColor(replyQuote.senderId),
                )}
              >
                {replyQuote.senderName}
              </span>
              <span
                className={cn(
                  'block truncate text-[12px]',
                  mine ? 'text-white/80' : 'text-muted-foreground',
                )}
              >
                {replyQuote.preview}
              </span>
            </button>
          )}

          {burn.mode !== 'off' ? (
            <button
              type="button"
              className="flex w-full min-w-[13rem] items-center gap-3 rounded-xl px-1 py-0.5 text-left transition-opacity enabled:hover:opacity-85 disabled:cursor-default"
              disabled={busy || (!group && mine)}
              onClick={() => void prepare()}
            >
              <span
                className={cn(
                  'grid size-9 shrink-0 place-items-center rounded-full',
                  mine
                    ? 'bg-white/18 text-white'
                    : 'bg-orange-500/14 text-orange-600 dark:text-orange-300',
                )}
              >
                <Flame size={18} />
              </span>
              <span className="min-w-0 flex-1">
                <span className="block text-sm font-semibold">阅后即焚消息</span>
                <span
                  className={cn(
                    'mt-0.5 block text-xs',
                    mine ? 'text-[var(--bubble-out-meta)]' : 'text-[var(--bubble-in-meta)]',
                  )}
                >
                  {timed ? <Countdown end={limit} /> : burnLabel(burn)}
                  {' · '}
                  {!group && mine
                    ? m.revealedAt
                      ? '对方已查看'
                      : '等待对方查看'
                    : '点击解密查看'}
                </span>
              </span>
            </button>
          ) : body ? (
            isLongText ? (
              <div>
                <div className={cn('relative', !expandedLong && 'max-h-72 overflow-hidden')}>
                  <Content
                    payload={body}
                    inverse={mine}
                    highlight={highlightTerm}
                    gallery={gallery}
                    audioMeta={audioMeta}
                  />
                  {!expandedLong && (
                    <div
                      aria-hidden="true"
                      className={cn(
                        'pointer-events-none absolute inset-x-0 bottom-0 h-14 bg-gradient-to-t to-transparent',
                        mine ? 'from-[var(--bubble-out)]' : 'from-[var(--bubble-in)]',
                      )}
                    />
                  )}
                </div>
                <button
                  type="button"
                  onClick={(e) => {
                    e.stopPropagation();
                    setExpandedLong((v) => !v);
                  }}
                  className={cn(
                    'mt-1.5 inline-flex items-center rounded-lg px-2 py-0.5 text-xs font-semibold transition-colors',
                    mine
                      ? 'bg-white/16 text-white hover:bg-white/24'
                      : 'bg-primary/10 text-primary hover:bg-primary/18',
                  )}
                >
                  {expandedLong ? '收起长文' : '展开全文'}
                </button>
              </div>
            ) : (
              <Content
                payload={body}
                inverse={mine}
                inlineTail={inlineMeta ? metaContent : undefined}
                highlight={highlightTerm}
                gallery={gallery}
                audioMeta={audioMeta}
              />
            )
          ) : !failed ? (
            <span
              className={cn(
                'text-sm italic',
                mine ? 'text-[var(--bubble-out-meta)]' : 'text-muted-foreground',
              )}
            >
              加载中…
            </span>
          ) : (
            <div className="flex flex-wrap items-center gap-2 text-sm">
              <span className={mine ? 'text-[var(--bubble-out-meta)]' : 'text-muted-foreground'}>
                {group ? '无法解密，密钥可能未同步' : '本机无法解密此消息'}
              </span>
              <Button
                disabled={busy}
                variant="link"
                className={cn('h-auto min-h-0 px-1 py-0 text-xs', mine && 'dark:text-white')}
                onClick={() => void sync()}
              >
                <RotateCcw size={12} />
                {group ? '同步密钥' : '重试'}
              </Button>
            </div>
          )}

          {/* 右下角元数据：短文本已内联贴合末行；媒体/多段文本单独在底行展示 */}
          {!inlineMeta && (
            <div
              className={cn(
                'mt-1 flex flex-wrap items-center justify-end',
                isMedia && 'px-1.5 pb-0.5',
              )}
            >
              {metaContent}
            </div>
          )}
        </div>

        {/* 对方消息右侧悬浮操作（快捷回复 + 更多菜单） */}
        {!mine && !selecting && (
          <div className="hidden shrink-0 items-center gap-1 md:flex md:opacity-0 md:transition-opacity md:group-hover:opacity-100 md:focus-within:opacity-100">
            <Button
              type="button"
              variant="ghost"
              aria-label="回复消息"
              title="回复消息"
              className="size-7 min-h-0 min-w-0 rounded-full bg-card/85 p-0 text-muted-foreground shadow-xs backdrop-blur-sm hover:text-primary"
              onClick={() => onQuickReply(body)}
            >
              <Reply size={14} />
            </Button>
            <Button
              type="button"
              variant="ghost"
              aria-label="更多消息操作"
              title="更多操作（右键气泡亦可打开）"
              className="size-7 min-h-0 min-w-0 rounded-full bg-card/85 p-0 text-muted-foreground shadow-xs backdrop-blur-sm hover:text-foreground"
              onClick={(e) => openMenuAtElement(e.currentTarget)}
            >
              <Ellipsis size={14} />
            </Button>
          </div>
        )}

        {/* 己方头像（贴底对齐，与对方头像形成清晰对称） */}
        {mine && reserveAvatar && (
          <div className="w-8 shrink-0">
            {showAvatar && (
              <button
                type="button"
                aria-label={`查看 ${name} 的资料`}
                onClick={(e) => {
                  e.stopPropagation();
                  onOpenProfile?.(m.senderId);
                }}
                className="block rounded-full transition-transform hover:scale-105"
              >
                <EntityAvatar seed={m.senderId} name={name} avatarId={avatarId} size="xs" />
              </button>
            )}
          </div>
        )}
      </div>
      {swipeX <= -16 && (
        <span
          aria-hidden="true"
          className="pointer-events-none absolute top-1/2 right-2 -translate-y-1/2 rounded-full bg-primary/15 p-1.5 text-primary"
        >
          <Reply size={14} />
        </span>
      )}

      {/* 气泡下方快捷表情回应胶囊（与气泡左右边缘对齐，不影响头像贴底定位） */}
      {m.reactions.length > 0 && (
        <div
          className={cn(
            'mt-1 flex flex-wrap gap-1',
            mine ? 'justify-end pr-10.5' : 'justify-start pl-10.5',
          )}
        >
          {m.reactions.map((r) => (
            <button
              key={r.emoji}
              type="button"
              aria-pressed={r.reacted}
              onClick={(e) => {
                e.stopPropagation();
                onReact(r.emoji);
              }}
              className={cn(
                'inline-flex items-center gap-1 rounded-full border px-2 py-0.5 text-xs transition-all hover:scale-105 active:scale-95',
                r.reacted
                  ? 'border-primary/45 bg-primary/14 font-medium text-primary'
                  : 'border-border/75 bg-card/90 text-foreground shadow-2xs hover:bg-muted',
              )}
            >
              <span className="text-[13px] leading-none">{r.emoji}</span>
              <span className="text-[11px] tabular-nums">{r.count}</span>
            </button>
          ))}
        </div>
      )}

      {phase !== 'closed' && (
        <Viewer close={close}>
          {timed && (
            <div className="flex items-center justify-center gap-2 rounded-2xl bg-destructive/12 px-4 py-2.5 text-center text-base font-semibold text-destructive">
              <Flame size={18} />
              <Countdown end={limit} />
            </div>
          )}
          {phase === 'failed' ? (
            <div className="space-y-3 text-center">
              <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                {error}
              </p>
              <Button onClick={() => void prepare()}>重试</Button>
            </div>
          ) : (
            <>
              {phase !== 'visible' && (
                <p role="status" className="py-4 text-center text-sm text-muted-foreground">
                  {phase === 'preparing'
                    ? '正在解密内容…'
                    : phase === 'media'
                      ? '正在准备媒体…'
                      : '正在确认查看…'}
                </p>
              )}
              {phase === 'visible' && burn.mode === 'view_once' && (
                <div className="flex items-center justify-center gap-1.5 rounded-xl bg-destructive/10 px-3 py-2 text-sm font-medium text-destructive">
                  <Flame size={15} />
                  关闭后立即销毁
                </div>
              )}
              {payload && (payload.type !== 'text' || phase === 'visible') && (
                <div className="rounded-2xl bg-muted/60 p-4">
                  <Content
                    payload={payload}
                    concealed={phase !== 'visible'}
                    onReady={() => {
                      if (phase === 'media') void confirm(token);
                    }}
                  />
                </div>
              )}
            </>
          )}
        </Viewer>
      )}
    </article>
  );
});

function Countdown({ end }: { end: number }) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = setInterval(() => tick(Date.now()), 250);
    return () => clearInterval(timer);
  }, []);
  return (
    <span className="tabular-nums">{Math.max(0, Math.ceil((end - now) / 1000))} 秒后销毁</span>
  );
}

function Viewer({ close, children }: { close: () => void; children: React.ReactNode }) {
  useEffect(() => {
    const marker = crypto.randomUUID();
    history.pushState({ viewer: marker }, '');
    window.addEventListener('popstate', close);
    window.addEventListener('pagehide', close);
    return () => {
      window.removeEventListener('popstate', close);
      window.removeEventListener('pagehide', close);
      if (history.state?.viewer === marker) history.back();
    };
  }, []);
  return (
    <Panel title="阅后即焚消息" hint="无法阻止截图或录屏，请保护消息内容。" close={close}>
      {children}
    </Panel>
  );
}
