import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import type { GroupDetail } from '@sepril/shared';
import { ArrowLeft, ShieldCheck, LockKeyhole } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { api } from '@/lib/device';
import { explain } from '@/lib/account';
import { ApiError } from '@/core/api';
import type { Payload } from '@/core/messaging';
import {
  HistoryRequests,
  merge,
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
  const removed = useRef(new Set<string>()),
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
  const gone = useCallback((id: string) => {
    removed.current.add(id);
    local.current.delete(id);
    set((old) => (old.some((m) => m.id === id) ? old.filter((m) => m.id !== id) : old));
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
            gone(m.id);
            if (!room.group) void chat.store.deleteMessage(m.id).catch(report);
          } else valid.push(m);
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
    <section className="flex min-h-0 min-w-0 flex-1 flex-col" aria-label={group?.name ?? room.name}>
      <header className="flex min-h-[4.25rem] shrink-0 items-center gap-2 border-b bg-card px-2 md:px-5">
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
          <h2 className="truncate font-semibold">{group?.name ?? room.name}</h2>
          <p className="flex items-center gap-1 text-xs text-muted-foreground">
            <LockKeyhole size={13} />
            {group && `${group.members.length} 人 · `}端到端加密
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
          <div ref={list} className="mx-auto max-w-3xl space-y-4 p-4 md:p-6">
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
            {messages.map((m) => (
              <MessageBubble
                key={m.id}
                hub={hub}
                m={m}
                name={
                  m.senderId === self
                    ? '我'
                    : room.group
                      ? (names.get(m.senderId) ?? '已离群成员')
                      : room.name
                }
                mine={m.senderId === self}
                initial={local.current.get(m.id)}
                revision={revision}
                gone={gone}
                reload={load}
              />
            ))}
          </div>
        </div>
      </Composer>
    </section>
  );
}
