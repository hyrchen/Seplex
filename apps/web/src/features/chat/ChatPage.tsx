import { useEffect, useState } from 'react';
import { MessageCirclePlus, Hash, Search, Plus, MessagesSquare, RefreshCw, X } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Toast } from '@/components/ui/toast';
import { openMessaging } from '@/core/messaging';
import { connectWebSocket } from '@/core/api';
import { api, type Session } from '@/lib/device';
import { deviceName, explain } from '@/lib/account';
import { cn } from '@/lib/utils';
import { listGroups } from './groups';
import { filterRooms, roomKey, stamp, type Hub, type Room, type Signal } from './model';
import { People } from './People';
import { Conversation } from './Conversation';

// 快速切换设置页时，先等旧实例释放棘轮，再读最新快照。
let released = Promise.resolve();
type ChatProps = { session: Session; title: string };
export function ChatPage(props: ChatProps) {
  return <SessionChat key={props.session.deviceId} {...props} />;
}

function SessionChat({ session, title }: ChatProps) {
  const [hub, setHub] = useState<Hub>(),
    [attempt, retry] = useState(0),
    [failure, fail] = useState(''),
    [notice, notify] = useState('');
  const [version, update] = useState(0);
  useEffect(() => {
    let live = true,
      socket: ReturnType<typeof connectWebSocket> | undefined;
    const listeners: Hub['listeners'] = new Set();
    const emit = (event: Signal) => {
      if (live) for (const fn of listeners) fn(event);
    };
    const report = (e: unknown) => {
      if (live) notify(explain(e));
    };
    const refresh = () => {
      if (live) update((v) => v + 1);
    };
    // Shell 持有连接；只借用存储方法，并在 api 单例上隔离 dispose 写入的 deviceId。
    const client: typeof api = Object.create(api);
    const opening = released
      .then(async () => {
        if (!live) return;
        const chat = await openMessaging(
          client,
          session.user,
          deviceName(navigator.userAgent),
          (id) => emit({ type: 'remove', id }),
          report,
          { ...session.storage, close: () => undefined },
        );
        if (live) {
          setHub({ chat, listeners, notify, refresh });
          socket = connectWebSocket(
            session.deviceId,
            (event) => {
              void chat.handleEvent(event).catch(report);
              emit(event);
              if (event.type === 'group.session_key') {
                const id = event.data.groupId;
                void chat.groups
                  .syncGroupSessionKeys(id)
                  .then(() => emit({ type: 'keys', id }))
                  .catch(report);
              } else if (event.type === 'device.key_changed')
                notify('设备密钥已变化，请与对方重新核验安全码');
              else if (event.type !== 'typing' && event.type !== 'presence') refresh();
            },
            () => {
              refresh();
              emit({ type: 'refresh' });
            },
          );
        }
        return chat;
      })
      .catch((e) => {
        if (live) fail(explain(e));
      });
    return () => {
      live = false;
      socket?.close();
      listeners.clear();
      released = opening
        .then(async (chat) => {
          if (chat) await chat.dispose();
        })
        .catch(() => {
          console.error('聊天实例释放失败');
        });
    };
  }, [session, attempt]);
  if (!hub)
    return (
      <div className="m-auto p-5 text-center" role="status">
        {failure || '正在打开加密会话…'}
        {failure && (
          <Button
            variant="link"
            onClick={() => {
              fail('');
              retry((v) => v + 1);
            }}
          >
            重试
          </Button>
        )}
      </div>
    );
  return (
    <>
      <Directory hub={hub} version={version} self={session.user.id} title={title} />
      {notice && <Toast key={notice} message={notice} onClose={() => notify('')} />}
    </>
  );
}
type Entry = Room & { count?: number; time: string | null };
function Directory({
  hub,
  self,
  version,
  title,
}: {
  hub: Hub;
  self: string;
  version: number;
  title: string;
}) {
  const [query, setQuery] = useState(
    () => new URLSearchParams(location.hash.split('?')[1] ?? '').get('q') ?? '',
  );
  function search(value: string) {
    setQuery(value);
    const params = new URLSearchParams(location.hash.split('?')[1] ?? '');
    if (value.trim()) params.set('q', value);
    else params.delete('q');
    const next = params.toString();
    history.replaceState(null, '', location.pathname + '#/chat' + (next ? `?${next}` : ''));
  }
  const [items, setItems] = useState<Entry[]>(),
    [room, select] = useState<Room>(),
    [dialog, show] = useState<'create' | 'direct'>(),
    [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    Promise.all([listGroups(), api.conversations()])
      .then(([groups, { conversations }]) => {
        if (!live) return;
        setError('');
        setItems([
          ...groups.map((g) => ({
            group: true,
            id: g.id,
            name: g.name,
            count: g.memberCount,
            time: g.lastMessageAt,
          })),
          ...conversations.map((c) => ({
            group: false,
            id: c.peer.id,
            name: c.peer.username,
            time: c.lastMessageAt,
          })),
        ]);
      })
      .catch((e) => {
        if (live) setError(explain(e));
      });
    return () => {
      live = false;
    };
  }, [version]);
  const matches = items && filterRooms(items, query);
  function enter(r: Room) {
    select(r);
    show(undefined);
    hub.refresh();
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <aside
        className={cn(
          'flex w-full shrink-0 flex-col bg-background md:w-[264px] md:border-r md:border-border/70',
          room && 'hidden md:flex',
        )}
      >
        <header className="flex h-16 shrink-0 items-center justify-between gap-1 pl-5 pr-2">
          <h1 className="truncate text-[17px] font-semibold" title={title}>
            {title}
          </h1>
          <div className="flex">
            <Button
              variant="ghost"
              className="px-0"
              aria-label="发起私聊"
              title="发起私聊"
              onClick={() => show('direct')}
            >
              <MessageCirclePlus />
            </Button>
            <Button
              variant="ghost"
              className="px-0"
              aria-label="创建群聊"
              title="创建群聊"
              onClick={() => show('create')}
            >
              <Plus />
            </Button>
          </div>
        </header>
        <div className="mx-2 mb-2 flex items-center gap-2 rounded-lg bg-muted/60 px-3 text-muted-foreground transition-colors focus-within:bg-card focus-within:ring-1 focus-within:ring-primary/30">
          <Search size={16} />
          <input
            aria-label="搜索会话"
            placeholder="搜索会话"
            className="h-10 min-w-0 flex-1 bg-transparent text-foreground outline-none placeholder:text-muted-foreground/75 md:h-9 md:text-sm"
            value={query}
            onChange={(e) => search(e.target.value)}
            onKeyDown={(e) => {
              if (e.key === 'Escape') search('');
            }}
          />
          {query && (
            <button
              className="grid size-7 place-items-center rounded-md hover:bg-muted"
              aria-label="清除搜索"
              onClick={() => search('')}
            >
              <X size={15} />
            </button>
          )}
        </div>
        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 pb-6"
          onKeyDown={(e) => {
            if (!['ArrowDown', 'ArrowUp'].includes(e.key)) return;
            const rows = Array.from(
              e.currentTarget.querySelectorAll<HTMLButtonElement>('[data-room]'),
            );
            const i = rows.indexOf(e.target as HTMLButtonElement);
            if (i < 0) return;
            e.preventDefault();
            rows[(i + (e.key === 'ArrowDown' ? 1 : -1) + rows.length) % rows.length]?.focus();
          }}
        >
          {error ? (
            <p role="alert" className="p-3 text-sm text-destructive">
              {error}
              <Button variant="link" onClick={hub.refresh}>
                <RefreshCw />
                重试
              </Button>
            </p>
          ) : (
            !items && (
              <p className="p-4" role="status">
                加载会话中…
              </p>
            )
          )}
          {matches && !matches.length && query.trim() && (
            <p role="status" className="py-8 text-center text-sm text-muted-foreground">
              没有匹配的会话
            </p>
          )}
          {matches &&
            [true, false].map((group) => {
              const rows = matches.filter((i) => i.group === group);
              if (!rows.length && query.trim()) return null;
              return (
                <section key={String(group)}>
                  <h2 className="px-3 pt-4 pb-2 text-[13px] font-medium text-muted-foreground/90">
                    {group ? '群聊' : '私聊'}
                    <span className="ml-1.5 tabular-nums text-muted-foreground">{rows.length}</span>
                  </h2>
                  {rows.map((r) => {
                    const active = room && roomKey(room) === roomKey(r);
                    return (
                      <button
                        data-room
                        key={r.id}
                        aria-current={active ? 'true' : undefined}
                        className={cn(
                          'flex w-full items-center gap-2.5 rounded-xl px-3 py-2 text-left text-sm transition-colors hover:bg-muted/70 active:bg-muted',
                          active && 'bg-accent text-primary hover:bg-accent',
                        )}
                        onClick={() => select(r)}
                      >
                        <span
                          aria-hidden
                          className={cn(
                            'grid size-8 shrink-0 place-items-center font-semibold',
                            group
                              ? 'text-muted-foreground/80'
                              : 'rounded-full bg-muted text-foreground',
                          )}
                        >
                          {group ? <Hash size={19} /> : Array.from(r.name)[0]?.toUpperCase()}
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{r.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {group && `${r.count} 人，`}
                            {stamp(r.time)}
                          </span>
                        </span>
                      </button>
                    );
                  })}
                  {!rows.length && (
                    <div className="py-3 text-center text-sm text-muted-foreground">
                      {group && <p>还没有加入群聊</p>}
                      <Button variant="link" onClick={() => show(group ? 'create' : 'direct')}>
                        {group ? '创建群聊' : '发起私聊'}
                      </Button>
                    </div>
                  )}
                </section>
              );
            })}
        </div>
      </aside>
      {room ? (
        <Conversation
          key={roomKey(room)}
          room={room}
          hub={hub}
          self={self}
          back={() => select(undefined)}
        />
      ) : (
        <div className="hidden min-w-0 flex-1 flex-col items-center justify-center bg-background p-6 text-center md:flex">
          <div className="grid size-16 place-items-center rounded-2xl bg-card text-muted-foreground ring-1 ring-border/70">
            <MessagesSquare size={30} strokeWidth={1.5} />
          </div>
          <p className="mt-4 text-base font-semibold">选择一个会话开始聊天</p>
          <Button className="mt-5" onClick={() => show('direct')}>
            <MessageCirclePlus />
            新建私聊
          </Button>
        </div>
      )}
      {dialog && <People mode={dialog} self={self} close={() => show(undefined)} enter={enter} />}
    </div>
  );
}
