import { useEffect, useState } from 'react';
import { MessageCirclePlus, Users, UserRound, Plus, MessagesSquare, RefreshCw } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Toast } from '@/components/ui/toast';
import { openMessaging } from '@/core/messaging';
import { connectWebSocket } from '@/core/api';
import { api, type Session } from '@/lib/device';
import { deviceName, explain } from '@/lib/account';
import { cn } from '@/lib/utils';
import { listGroups } from './groups';
import { roomKey, stamp, type Hub, type Room, type Signal } from './model';
import { People } from './People';
import { Conversation } from './Conversation';

// 快速切换设置页时，先等旧实例释放棘轮，再读最新快照。
let released = Promise.resolve();
export function ChatPage({ session }: { session: Session }) {
  return <SessionChat key={session.deviceId} session={session} />;
}

function SessionChat({ session }: { session: Session }) {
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
      <Directory hub={hub} version={version} self={session.user.id} />
      {notice && <Toast key={notice} message={notice} onClose={() => notify('')} />}
    </>
  );
}
type Entry = Room & { count?: number; time: string | null };
function Directory({ hub, self, version }: { hub: Hub; self: string; version: number }) {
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
  function enter(r: Room) {
    select(r);
    show(undefined);
    hub.refresh();
  }
  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <aside
        className={cn(
          'flex w-full shrink-0 flex-col border-r bg-card md:w-60 lg:w-72 xl:w-80',
          room && 'hidden md:flex',
        )}
      >
        <header className="flex items-center justify-between px-4 py-3">
          <h1 className="text-xl font-semibold">会话</h1>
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
            <Button className="px-3" onClick={() => show('create')}>
              <Plus />
              创建群聊
            </Button>
          </div>
        </header>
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
          {items &&
            [true, false].map((group) => {
              const rows = items.filter((i) => i.group === group);
              return (
                <section key={String(group)}>
                  <h2 className="px-3 pt-4 pb-2 text-sm font-medium text-muted-foreground">
                    {group ? '群聊' : '私聊'} · {rows.length}
                  </h2>
                  {rows.map((r) => {
                    const Icon = group ? Users : UserRound,
                      active = room && roomKey(room) === roomKey(r);
                    return (
                      <button
                        data-room
                        key={r.id}
                        aria-current={active ? 'true' : undefined}
                        className={cn(
                          'flex w-full items-center gap-3 rounded-xl p-3 text-left hover:bg-muted',
                          active && 'bg-accent hover:bg-accent',
                        )}
                        onClick={() => select(r)}
                      >
                        <span className="grid size-10 shrink-0 place-items-center rounded-full bg-muted text-primary">
                          <Icon size={20} />
                        </span>
                        <span className="min-w-0 flex-1">
                          <span className="block truncate font-medium">{r.name}</span>
                          <span className="block text-xs text-muted-foreground">
                            {group && `${r.count} 人 · `}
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
        <div className="m-auto hidden p-6 text-center text-muted-foreground md:block">
          <MessagesSquare className="mx-auto mb-4 text-primary" size={44} />
          <p>选择会话，开始加密聊天</p>
        </div>
      )}
      {dialog && <People mode={dialog} self={self} close={() => show(undefined)} enter={enter} />}
    </div>
  );
}
