import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { GroupDetail } from '@seplex/shared';
import { ArrowLeft, ShieldCheck, LockKeyhole } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/device';
import { explain, formatDateTime } from '@/lib/account';
import { ApiError } from '@/core/api';
import type { Payload } from '@/core/messaging';
import {
  HistoryRequests,
  merge,
  stamp,
  tombstone,
  terminalEvent,
  type Terminal,
  deadline,
  type Message,
  type Room,
  type Hub,
  type Signal,
} from './model';
import { Management } from './People';
import { Verify } from './Verify';
import { MessageBubble } from './MessageBubble';
import { Composer } from './Composer';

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
    [verify, show] = useState(false);
  const [revision, keys] = useState(0),
    [ready, loaded] = useState(false),
    [cursor, older] = useState<string>(),
    [loading, busy] = useState(false);
  const removed = useRef(new Map<string, Terminal>()),
    local = useRef(new Map<string, Payload>()),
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
    set((old) =>
      old.some((m) => m.id === id) ? old.map((m) => (m.id === id ? tombstone(m, status) : m)) : old,
    );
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
              return prev && (prev.revealedAt || prev.revealedAt === m.revealedAt) ? prev : m;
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
    };
  }, [hub, room.id]);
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
    if (m.burn.mode === 'off') local.current.set(m.id, payload);
    pinned.current = true;
    set((old) => merge(old, [m], removed.current));
    hub.refresh();
  }
  const names = new Map(group?.members.map((m) => [m.userId, m.username]));
  return (
    <section
      className="flex min-h-0 min-w-0 flex-1 flex-col bg-background"
      aria-label={group?.name ?? room.name}
    >
      <header className="flex min-h-16 shrink-0 items-center gap-2 border-b border-border/70 bg-card px-2 md:pr-5">
        <Button
          aria-label="返回会话列表"
          variant="ghost"
          title="返回会话列表"
          className="px-0"
          onClick={back}
        >
          <ArrowLeft />
        </Button>
        <div className="min-w-0 flex-1">
          <h2 className="truncate text-[15px] font-semibold">{group?.name ?? room.name}</h2>
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <LockKeyhole size={13} />
            {group && `${group.members.length} 人，`}端到端加密
          </p>
        </div>
        {group && (
          <Management
            hub={hub}
            self={self}
            group={group}
            updated={() => {
              updateGroup();
              hub.refresh();
            }}
            back={back}
          />
        )}
        {!room.group && (
          <Button
            aria-label="核验设备安全码"
            variant="ghost"
            className="px-0"
            onClick={() => show(true)}
          >
            <ShieldCheck />
          </Button>
        )}
      </header>
      {verify && <Verify hub={hub} id={room.id} name={room.name} close={() => show(false)} />}
      {visibleError && (
        <div role="alert" className="px-4 text-sm text-destructive">
          {visibleError}
          <Button variant="link" onClick={() => refresh()}>
            重试
          </Button>
        </div>
      )}
      <Composer hub={hub} room={room} sent={sent}>
        <div
          ref={box}
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain [overflow-anchor:none]"
          onScroll={(e) => {
            const el = e.currentTarget;
            pinned.current = el.scrollHeight - el.scrollTop - el.clientHeight < 60;
          }}
        >
          <div ref={list} className="mx-auto max-w-4xl space-y-3 px-3 py-5 md:px-0">
            {cursor && (
              <Button
                className="mx-auto flex"
                variant="link"
                disabled={loading}
                onClick={() => void load(cursor)}
              >
                {loading ? '正在加载…' : '加载更早消息'}
              </Button>
            )}
            {!messages.length && !visibleError && (
              <p role="status" className="py-10 text-center text-sm text-muted-foreground">
                {ready ? '还没有消息，发送第一条消息吧' : '正在加载消息…'}
              </p>
            )}
            {messages.map((m) => {
              const name =
                m.senderId === self
                  ? '我'
                  : room.group
                    ? (names.get(m.senderId) ?? '已离群成员')
                    : room.name;
              return m.status === 'recalled' || m.status === 'destroyed' ? (
                <TombstoneBubble key={m.id} m={m} name={name} mine={m.senderId === self} />
              ) : (
                <MessageBubble
                  key={m.id}
                  hub={hub}
                  m={m}
                  name={name}
                  mine={m.senderId === self}
                  initial={local.current.get(m.id)}
                  revision={revision}
                  gone={gone}
                  reload={load}
                />
              );
            })}
          </div>
        </div>
      </Composer>
    </section>
  );
}

function TombstoneBubble({ m, name, mine }: { m: Message; name: string; mine: boolean }) {
  const expired =
    m.status === 'destroyed' && !!m.expiresAt && Date.parse(m.expiresAt) <= Date.now();
  const notice =
    m.status === 'recalled'
      ? mine
        ? '你撤回了一条消息'
        : '消息已撤回'
      : expired
        ? '消息已过期'
        : '消息已销毁';
  return (
    <article
      data-status={m.status}
      className="group flex min-w-0 items-start gap-3 rounded-xl px-1 py-1.5 md:px-2"
    >
      <span
        aria-hidden
        className="grid size-9 shrink-0 place-items-center rounded-full bg-muted text-sm font-medium text-muted-foreground"
      >
        {Array.from(name)[0]}
      </span>
      <div className="min-w-0 flex-1">
        <header className="mb-1 flex min-w-0 items-baseline gap-2">
          <strong className="truncate text-[13px] font-medium text-muted-foreground">{name}</strong>
          <time
            className="shrink-0 text-xs tabular-nums text-muted-foreground/85"
            dateTime={m.createdAt}
            title={formatDateTime(m.createdAt)}
          >
            {stamp(m.createdAt)}
          </time>
        </header>
        <div
          role="status"
          className="w-fit max-w-full rounded-2xl rounded-tl-md border border-border/70 bg-muted/70 px-3.5 py-2.5 text-sm text-muted-foreground"
        >
          {notice}
        </div>
      </div>
    </article>
  );
}
