import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { GroupDetail } from '@seplex/shared';
import {
  ArrowDown,
  ArrowLeft,
  Info,
  MessageSquare,
  PanelRight,
  ShieldCheck,
} from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EntityAvatar } from '@/components/ui/entity-avatar';
import { api } from '@/lib/device';
import { explain, formatDateTime } from '@/lib/account';
import { ApiError } from '@/core/api';
import type { Payload } from '@/core/messaging';
import { cn } from '@/lib/utils';
import {
  HistoryRequests,
  merge,
  tombstone,
  terminalEvent,
  type Terminal,
  deadline,
  type Message,
  type Room,
  type Hub,
  type Signal,
} from './model';
import { Management, RoomInfoPanel } from './People';
import { Verify } from './Verify';
import { MessageBubble } from './MessageBubble';
import { Composer } from './Composer';

function dayKey(iso: string): string {
  const d = new Date(iso);
  return `${d.getFullYear()}-${d.getMonth()}-${d.getDate()}`;
}

function dayLabel(iso: string): string {
  const d = new Date(iso);
  const now = new Date();
  const today = new Date(now.getFullYear(), now.getMonth(), now.getDate()).getTime();
  const target = new Date(d.getFullYear(), d.getMonth(), d.getDate()).getTime();
  const diff = Math.round((today - target) / 86400000);
  if (diff === 0) return '今天';
  if (diff === 1) return '昨天';
  if (d.getFullYear() === now.getFullYear()) return `${d.getMonth() + 1} 月 ${d.getDate()} 日`;
  return `${d.getFullYear()} 年 ${d.getMonth() + 1} 月 ${d.getDate()} 日`;
}

function timeOnly(iso: string): string {
  const d = new Date(iso);
  return `${String(d.getHours()).padStart(2, '0')}:${String(d.getMinutes()).padStart(2, '0')}:${String(d.getSeconds()).padStart(2, '0')}`;
}

function isSameCluster(a?: Message, b?: Message): boolean {
  if (!a || !b) return false;
  if (a.status === 'recalled' || a.status === 'destroyed') return false;
  if (b.status === 'recalled' || b.status === 'destroyed') return false;
  if (a.senderId !== b.senderId) return false;
  if (dayKey(a.createdAt) !== dayKey(b.createdAt)) return false;
  return Math.abs(Date.parse(b.createdAt) - Date.parse(a.createdAt)) <= 5 * 60 * 1000;
}

export function Conversation({
  hub,
  self,
  room,
  back,
}: {
  hub: Hub;
  self: string;
  room: Room;
  back: () => void;
}) {
  const { chat } = hub;
  const [group, detail] = useState<GroupDetail>(),
    [messages, set] = useState<Message[]>([]),
    [error, fail] = useState(''),
    [verify, show] = useState(false),
    [infoOpen, setInfoOpen] = useState(false),
    [showJump, setShowJump] = useState(false);
  const [revision, keys] = useState(0),
    [ready, loaded] = useState(false),
    [cursor, older] = useState<string>(),
    [loading, busy] = useState(false),
    [resolvedPayloads, setResolvedPayloads] = useState<Map<string, Payload>>(() => new Map());
  const removed = useRef(new Map<string, Terminal>()),
    local = useRef(new Map<string, Payload>()),
    reportedReads = useRef(new Set<string>()),
    active = useRef(true);
  const box = useRef<HTMLDivElement>(null),
    list = useRef<HTMLDivElement>(null),
    pinned = useRef(true),
    anchor = useRef<number | null>(null);
  const [history] = useState(() => new HistoryRequests());
  const [historyError, setHistoryError] = useState('');
  const detailVersion = useRef(0);
  const visibleError = historyError || error;
  // 群详情、密钥同步和消息请求独立完成，不互相清除失败提示。
  const syncVersion = useRef(0);

  const gone = useCallback((id: string, status: Terminal = 'destroyed') => {
    if (removed.current.get(id) === 'recalled' || removed.current.get(id) === status) return;
    removed.current.set(id, status);
    local.current.delete(id);
    setResolvedPayloads((prev) => {
      if (!prev.has(id)) return prev;
      const next = new Map(prev);
      next.delete(id);
      return next;
    });
    set((old) =>
      old.some((m) => m.id === id) ? old.map((m) => (m.id === id ? tombstone(m, status) : m)) : old,
    );
  }, []);

  const recordPayload = useCallback((id: string, payload: Payload) => {
    setResolvedPayloads((prev) => {
      if (prev.get(id) === payload) return prev;
      const next = new Map(prev);
      next.set(id, payload);
      return next;
    });
  }, []);

  function leave() {
    if (!active.current) return;
    active.current = false;
    hub.notify('群聊已删除或你已不在群内');
    back();
    hub.refresh();
  }

  function report(e: unknown) {
    if (!active.current) return;
    if (room.group && e instanceof ApiError && e.status === 404) leave();
    else fail(explain(e));
  }

  function updateGroup() {
    if (!room.group) return;
    const token = ++detailVersion.current;
    api
      .group(room.id)
      .then(({ group }) => {
        if (active.current && token === detailVersion.current) detail(group);
      })
      .catch((e) => {
        if (token === detailVersion.current) report(e);
      });
  }

  const load = useCallback(
    async (before?: string, reset = false) => {
      const request = history.start(reset, !!before);
      if (before) busy(true);
      try {
        const query = { limit: 50, before };
        const { messages: page } = room.group
          ? await api.groupMessages(room.id, query)
          : await api.messages(room.id, query);
        if (!active.current) return;
        const action = request.accept();
        if (action === 'ignore') return;
        const replace = action === 'replace';
        const valid: Message[] = [];
        for (const m of page) {
          if (m.status === 'recalled' || m.status === 'destroyed' || deadline(m) <= Date.now()) {
            gone(m.id, m.status === 'recalled' ? 'recalled' : 'destroyed');
            if (!room.group) void chat.store.deleteMessage(m.id).catch(report);
          }
          valid.push(m);
        }
        valid.reverse();
        if (replace) {
          const retained = new Set(valid.map((m) => m.id));
          for (const id of local.current.keys()) if (!retained.has(id)) local.current.delete(id);
        }
        if (before && box.current)
          anchor.current = box.current.scrollHeight - box.current.scrollTop;
        if (before || replace) older(page.length === 50 ? page.at(-1)?.createdAt : undefined);
        set((old) => {
          // 重连以服务端为准，避免离线期间被撤回的历史消息继续显示。
          const base = replace ? [] : old;
          const current = new Map(base.map((m) => [m.id, m]));
          return merge(
            base,
            valid.map((m) => {
              const prev = current.get(m.id);
              if (!prev) return m;
              const readCount = Math.max(prev.readCount, m.readCount);
              return prev.revealedAt || prev.revealedAt === m.revealedAt
                ? readCount === prev.readCount
                  ? prev
                  : { ...prev, readCount }
                : { ...m, readCount };
            }),
            removed.current,
          );
        });
        loaded(true);
        setHistoryError('');
      } catch (e) {
        if (!active.current || !request.canReport()) return;
        if (room.group && e instanceof ApiError && e.status === 404) leave();
        else setHistoryError(explain(e));
      } finally {
        if (before) busy(false);
      }
    },
    [room.id, room.group],
  );

  function refresh(reconnected = false) {
    fail('');
    const token = ++syncVersion.current;
    updateGroup();
    if (room.group)
      void chat.groups
        .syncGroupSessionKeys(room.id)
        .then(() => keys((v) => v + 1))
        .catch((e) => {
          if (token === syncVersion.current) report(e);
        });
    // 首屏还未落地时，反复重连不能持续作废已经在途的首屏。
    void load(undefined, !reconnected || !history.resetPending);
  }

  useEffect(() => {
    active.current = true;
    function event(e: Signal) {
      const terminal = terminalEvent(e);
      if (terminal) {
        gone(terminal.id, terminal.status);
        return;
      }
      switch (e.type) {
        case 'remove':
          gone(e.id);
          break;
        case 'refresh':
          refresh(true);
          break;
        case 'keys':
          if (room.group && e.id === room.id) keys((v) => v + 1);
          break;
        case 'group.deleted':
          if (room.group && e.data.groupId === room.id) leave();
          break;
        case 'group.updated':
          if (room.group && e.data.groupId === room.id) {
            if (!e.data.memberIds.includes(self)) leave();
            else updateGroup();
          }
          break;
        case 'device.key_changed':
          updateGroup();
          break;
        case 'group.message.new':
          if (room.group && e.data.groupId === room.id) void load();
          break;
        case 'message.new':
          if (!room.group && (e.data.senderId === room.id || e.data.recipientId === room.id))
            void load();
          break;
        case 'group.message.read':
          if (room.group && e.data.groupId === room.id) {
            const counts = new Map(e.data.items.map((item) => [item.messageId, item.readCount]));
            set((old) =>
              old.map((m) => {
                const next = counts.get(m.id);
                return next !== undefined && next > m.readCount ? { ...m, readCount: next } : m;
              }),
            );
          }
          break;
        case 'message.read':
          if (!room.group && (e.data.peerId === room.id || e.data.readerId === room.id)) {
            const counts = new Map(e.data.items.map((item) => [item.messageId, item.readCount]));
            set((old) =>
              old.map((m) => {
                const next = counts.get(m.id);
                return next !== undefined && next > m.readCount ? { ...m, readCount: next } : m;
              }),
            );
          }
          break;
        case 'group.message.revealed':
        case 'message.revealed':
          if (removed.current.has(e.data.messageId)) break;
          set((old) =>
            old.map((m) =>
              m.id === e.data.messageId
                ? { ...m, revealedAt: e.data.revealedAt, status: 'viewed' }
                : m,
            ),
          );
          break;
      }
    }
    hub.listeners.add(event);
    refresh();
    return () => {
      active.current = false;
      hub.listeners.delete(event);
      local.current.clear();
      reportedReads.current.clear();
    };
  }, [hub, room.id]);

  // 当前会话处于可见状态时，自动批量上报收到的普通消息已读，实时驱动发送方双勾与查看人数
  useEffect(() => {
    function reportVisibleReads() {
      if (!active.current || document.visibilityState === 'hidden') return;
      const unread = messages
        .filter(
          (m) =>
            m.senderId !== self &&
            m.burn.mode === 'off' &&
            m.status !== 'recalled' &&
            m.status !== 'destroyed' &&
            !reportedReads.current.has(m.id),
        )
        .map((m) => m.id);
      if (unread.length === 0) return;
      const batch = unread.slice(-200);
      for (const id of batch) reportedReads.current.add(id);
      const req = room.group
        ? api.markGroupMessagesRead(room.id, batch)
        : api.markMessagesRead(room.id, batch);
      void req
        .then(({ items }) => {
          if (!active.current || items.length === 0) return;
          const counts = new Map(items.map((item) => [item.messageId, item.readCount]));
          set((old) =>
            old.map((m) => {
              const next = counts.get(m.id);
              return next !== undefined && next > m.readCount ? { ...m, readCount: next } : m;
            }),
          );
        })
        .catch(() => {
          for (const id of batch) reportedReads.current.delete(id);
        });
    }
    reportVisibleReads();
    document.addEventListener('visibilitychange', reportVisibleReads);
    return () => document.removeEventListener('visibilitychange', reportVisibleReads);
  }, [messages, room.group, room.id, self]);

  useLayoutEffect(() => {
    const el = box.current;
    if (!el) return;
    if (anchor.current !== null) {
      el.scrollTop = el.scrollHeight - anchor.current;
      anchor.current = null;
    } else if (pinned.current) el.scrollTop = el.scrollHeight;
  }, [messages]);

  useEffect(() => {
    const el = box.current;
    if (!el || !list.current) return;
    const observer = new ResizeObserver(() => {
      if (pinned.current) el.scrollTop = el.scrollHeight;
    });
    observer.observe(list.current);
    observer.observe(el);
    return () => observer.disconnect();
  }, []);

  function sent(m: Message, payload: Payload) {
    if (removed.current.has(m.id)) return;
    // 发送完成后使正在返回的旧首屏失效，避免覆盖刚发出的消息。
    if (history.resetPending) void load(undefined, true);
    if (m.burn.mode === 'off') {
      local.current.set(m.id, payload);
      recordPayload(m.id, payload);
    }
    pinned.current = true;
    setShowJump(false);
    set((old) => merge(old, [m], removed.current));
    hub.refresh();
  }

  function jumpToBottom() {
    const el = box.current;
    if (!el) return;
    pinned.current = true;
    setShowJump(false);
    el.scrollTo({ top: el.scrollHeight, behavior: 'smooth' });
  }

  const names = new Map(group?.members.map((m) => [m.userId, m.username]));
  const roomTitle = group?.name ?? room.name;

  return (
    <div data-conversation="true" className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <section
        className="chat-canvas relative flex min-h-0 min-w-0 flex-1 flex-col"
        aria-label={roomTitle}
      >
        {/* 顶栏（Telegram Web A 中栏头部） */}
        <header className="z-10 flex h-15 shrink-0 items-center gap-1.5 border-b border-border/80 bg-card/95 px-2 backdrop-blur-md md:gap-2 md:px-4">
          <Button
            aria-label="返回会话列表"
            variant="ghost"
            title="返回会话列表"
            className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground md:hidden"
            onClick={back}
          >
            <ArrowLeft size={20} />
          </Button>
          <button
            type="button"
            onClick={() => setInfoOpen((v) => !v)}
            className="flex min-w-0 flex-1 items-center gap-3 rounded-xl px-1.5 py-1 text-left transition-colors hover:bg-muted/60"
          >
            <EntityAvatar seed={room.id} name={roomTitle} group={room.group} size="sm" />
            <div className="min-w-0 flex-1">
              <h2 className="truncate text-[15px] leading-tight font-semibold">{roomTitle}</h2>
              <p className="mt-0.5 truncate text-xs text-muted-foreground">
                {group
                  ? `${group.members.length} 名成员${group.autoClearDays ? ` · 每 ${group.autoClearDays} 天自动清空` : ''}`
                  : '私聊'}
              </p>
            </div>
          </button>

          <div className="flex shrink-0 items-center gap-0.5">
            {!room.group && (
              <Button
                aria-label="核验设备安全码"
                title="核验设备安全码"
                variant="ghost"
                className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-primary md:size-9"
                onClick={() => show(true)}
              >
                <ShieldCheck size={19} />
              </Button>
            )}
            <Button
              aria-label={infoOpen ? '收起会话信息' : '查看会话信息'}
              title={infoOpen ? '收起会话信息' : '查看会话信息'}
              variant="ghost"
              className={cn(
                'size-11 min-h-0 min-w-0 rounded-full p-0 md:size-9',
                infoOpen
                  ? 'bg-accent text-primary'
                  : 'text-muted-foreground hover:text-foreground',
              )}
              onClick={() => setInfoOpen((v) => !v)}
            >
              <PanelRight size={19} className="hidden xl:block" />
              <Info size={19} className="xl:hidden" />
            </Button>
            {group && (
              <Management
                hub={hub}
                self={self}
                group={group}
                onOpenInfo={() => setInfoOpen(true)}
                updated={() => {
                  updateGroup();
                  hub.refresh();
                }}
                back={back}
              />
            )}
          </div>
        </header>

        {verify && <Verify hub={hub} id={room.id} name={room.name} close={() => show(false)} />}

        {visibleError && (
          <div
            role="alert"
            className="z-10 flex items-center justify-between gap-2 border-b border-destructive/20 bg-destructive/10 px-4 py-2 text-xs font-medium text-destructive"
          >
            <span className="min-w-0 truncate">{visibleError}</span>
            <Button
              variant="link"
              className="h-auto min-h-0 shrink-0 px-1 py-0 text-xs text-destructive underline"
              onClick={() => refresh()}
            >
              重试
            </Button>
          </div>
        )}

        <Composer hub={hub} room={room} sent={sent}>
          <div className="relative flex min-h-0 flex-1 flex-col">
            <div
              ref={box}
              className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
              onScroll={(e) => {
                const el = e.currentTarget;
                const gap = el.scrollHeight - el.scrollTop - el.clientHeight;
                pinned.current = gap < 60;
                setShowJump(gap > 260);
              }}
            >
              <div ref={list} className="mx-auto max-w-[46rem] px-3 py-4 md:px-5">
                {cursor && (
                  <div className="mb-4 flex justify-center">
                    <button
                      type="button"
                      disabled={loading}
                      onClick={() => void load(cursor)}
                      className="rounded-full bg-[var(--bubble-system)] px-4 py-1.5 text-xs font-medium text-[var(--bubble-system-text)] backdrop-blur-md transition-opacity hover:opacity-90 disabled:opacity-50"
                    >
                      {loading ? '正在加载更早消息…' : '加载更早消息'}
                    </button>
                  </div>
                )}

                {!messages.length && !visibleError && (
                  <div className="flex flex-col items-center justify-center py-16 text-center">
                    <div className="tg-glass rounded-3xl border border-border/50 px-6 py-5 shadow-sm">
                      <MessageSquare size={22} className="mx-auto text-primary" />
                      <p role="status" className="mt-2 text-sm font-medium">
                        {ready ? '还没有消息，发送第一条消息吧' : '正在加载消息…'}
                      </p>
                    </div>
                  </div>
                )}

                {messages.map((m, index) => {
                  const prev = messages[index - 1];
                  const next = messages[index + 1];
                  const showDay = !prev || dayKey(prev.createdAt) !== dayKey(m.createdAt);
                  const groupedTop = isSameCluster(prev, m);
                  const groupedBottom = isSameCluster(m, next);
                  const mine = m.senderId === self;
                  const name = mine
                    ? '我'
                    : room.group
                      ? (names.get(m.senderId) ?? '已离群成员')
                      : room.name;

                  return (
                    <div key={m.id}>
                      {showDay && (
                        <div className="my-3.5 flex justify-center">
                          <span className="rounded-full bg-[var(--bubble-system)] px-3 py-1 text-[11.5px] font-medium text-[var(--bubble-system-text)] shadow-xs backdrop-blur-md">
                            {dayLabel(m.createdAt)}
                          </span>
                        </div>
                      )}
                      {m.status === 'recalled' || m.status === 'destroyed' ? (
                        <TombstoneBubble m={m} name={name} mine={mine} />
                      ) : (
                        <MessageBubble
                          hub={hub}
                          m={m}
                          name={name}
                          mine={mine}
                          showSender={room.group && !mine && !groupedTop}
                          showAvatar={room.group && !mine && !groupedBottom}
                          reserveAvatar={room.group && !mine}
                          groupedTop={groupedTop}
                          groupedBottom={groupedBottom}
                          initial={local.current.get(m.id)}
                          revision={revision}
                          gone={gone}
                          reload={load}
                          onResolved={recordPayload}
                        />
                      )}
                    </div>
                  );
                })}
              </div>
            </div>

            {showJump && (
              <button
                type="button"
                aria-label="回到底部"
                title="回到底部"
                onClick={jumpToBottom}
                className="tg-animate-pop absolute right-4 bottom-3 z-20 grid size-10 place-items-center rounded-full border border-border/70 bg-card text-foreground shadow-lg transition-transform hover:scale-105"
              >
                <ArrowDown size={18} />
              </button>
            )}
          </div>
        </Composer>
      </section>

      {/* Telegram Web A 风格右侧信息栏：宽屏内联三栏，中小屏抽屉覆盖 */}
      {infoOpen && (
        <>
          <div className="hidden w-[328px] shrink-0 border-l border-border/80 xl:flex">
            <RoomInfoPanel
              room={room}
              group={group}
              hub={hub}
              self={self}
              messages={messages}
              payloads={resolvedPayloads}
              hasMoreHistory={!!cursor}
              loadingHistory={loading}
              onLoadMoreHistory={() => cursor && void load(cursor)}
              back={back}
              updated={() => {
                updateGroup();
                hub.refresh();
              }}
              close={() => setInfoOpen(false)}
            />
          </div>
          <div className="fixed inset-0 z-30 flex justify-end bg-black/40 backdrop-blur-[1px] xl:hidden">
            <button
              type="button"
              aria-label="关闭详情栏背景"
              className="flex-1 cursor-default"
              onClick={() => setInfoOpen(false)}
            />
            <div className="h-full w-[min(22rem,88vw)] border-l border-border/80 shadow-2xl">
              <RoomInfoPanel
                room={room}
                group={group}
                hub={hub}
                self={self}
                messages={messages}
                payloads={resolvedPayloads}
                hasMoreHistory={!!cursor}
                loadingHistory={loading}
                onLoadMoreHistory={() => cursor && void load(cursor)}
                back={back}
                updated={() => {
                  updateGroup();
                  hub.refresh();
                }}
                close={() => setInfoOpen(false)}
              />
            </div>
          </div>
        </>
      )}
    </div>
  );
}

function TombstoneBubble({ m, name, mine }: { m: Message; name: string; mine: boolean }) {
  const expired =
    m.status === 'destroyed' && !!m.expiresAt && Date.parse(m.expiresAt) <= Date.now();
  const notice =
    m.status === 'recalled'
      ? mine
        ? '你撤回了一条消息'
        : `${name} 撤回了一条消息`
      : expired
        ? '一条消息已到期自动删除'
        : '一条阅后即焚消息已销毁';

  return (
    <article
      data-status={m.status}
      className="my-2 flex justify-center"
    >
      <div
        role="status"
        className="inline-flex items-center gap-2 rounded-full bg-[var(--bubble-system)] px-3.5 py-1 text-xs text-[var(--bubble-system-text)] backdrop-blur-md"
      >
        <span>{notice}</span>
        <time
          className="text-[11px] opacity-80 tabular-nums"
          dateTime={m.createdAt}
          title={formatDateTime(m.createdAt)}
        >
          {timeOnly(m.createdAt)}
        </time>
      </div>
    </article>
  );
}
