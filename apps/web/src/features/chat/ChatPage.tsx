import { useEffect, useState } from 'react';
import {
  MessageCirclePlus,
  MessagesSquare,
  RefreshCw,
  Search,
  Users,
  X,
} from 'lucide-react';
import { BrandLogo } from '@/components/ui/brand-logo';
import { Button } from '@/components/ui/button';
import { EntityAvatar } from '@/components/ui/entity-avatar';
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
              else if (
                event.type !== 'typing' &&
                event.type !== 'presence' &&
                event.type !== 'message.read' &&
                event.type !== 'group.message.read'
              )
                refresh();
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
      <div className="chat-canvas flex flex-1 items-center justify-center p-5" role="status">
        <div className="tg-glass rounded-2xl border border-border/70 px-6 py-4 text-center shadow-md">
          <p className="text-sm font-medium">{failure || '正在打开会话…'}</p>
          {failure && (
            <Button
              variant="link"
              className="mt-1"
              onClick={() => {
                fail('');
                retry((v) => v + 1);
              }}
            >
              重试
            </Button>
          )}
        </div>
      </div>
    );

  return (
    <>
      <Directory hub={hub} version={version} self={session.user.id} title={title} />
      {notice && <Toast key={notice} message={notice} onClose={() => notify('')} />}
    </>
  );
}

type Entry = Room & { count?: number; autoClearDays?: number | null; time: string | null };
type Tab = 'all' | 'direct' | 'group';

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
  const [tab, setTab] = useState<Tab>('all');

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
        const merged: Entry[] = [
          ...groups.map((g) => ({
            group: true,
            id: g.id,
            name: g.name,
            count: g.memberCount,
            autoClearDays: g.autoClearDays,
            time: g.lastMessageAt,
          })),
          ...conversations.map((c) => ({
            group: false,
            id: c.peer.id,
            name: c.peer.username,
            time: c.lastMessageAt,
          })),
        ];
        merged.sort((a, b) => {
          const ta = a.time ? Date.parse(a.time) : 0;
          const tb = b.time ? Date.parse(b.time) : 0;
          if (tb !== ta) return tb - ta;
          return a.name.localeCompare(b.name, 'zh-CN');
        });
        setItems(merged);
      })
      .catch((e) => {
        if (live) setError(explain(e));
      });
    return () => {
      live = false;
    };
  }, [version]);

  const matches = items && filterRooms(items, query);
  const visible = matches?.filter((item) =>
    tab === 'all' ? true : tab === 'group' ? item.group : !item.group,
  );
  const directCount = items?.filter((i) => !i.group).length ?? 0;
  const groupCount = items?.filter((i) => i.group).length ?? 0;

  function enter(r: Room) {
    select(r);
    show(undefined);
    hub.refresh();
  }

  return (
    <div className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
      <aside
        className={cn(
          'flex w-full shrink-0 flex-col bg-card md:w-[308px] md:border-r md:border-border/80 lg:w-[340px]',
          room && 'hidden md:flex',
        )}
      >
        {/* 顶栏：标题 + 新建入口 */}
        <header className="flex h-15 shrink-0 items-center justify-between gap-2 px-4 pt-1">
          <div className="flex min-w-0 items-center gap-2.5">
            <BrandLogo size={28} className="md:hidden" />
            <h1 className="truncate text-[18px] font-semibold tracking-[-0.025em]" title={title}>
              {title}
            </h1>
          </div>
          <div className="flex items-center gap-0.5">
            <Button
              variant="ghost"
              className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground md:size-9"
              aria-label="发起私聊"
              title="发起私聊"
              onClick={() => show('direct')}
            >
              <MessageCirclePlus size={19} />
            </Button>
            <Button
              variant="ghost"
              className="size-11 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground hover:text-foreground md:size-9"
              aria-label="创建群聊"
              title="创建群聊"
              onClick={() => show('create')}
            >
              <Users size={19} />
            </Button>
          </div>
        </header>

        {/* 浅灰平涂搜索框 */}
        <div className="px-3 pb-2">
          <div className="flex items-center gap-2 rounded-xl border border-transparent bg-muted/80 px-3 text-muted-foreground transition-all focus-within:border-primary/50 focus-within:bg-background focus-within:ring-2 focus-within:ring-primary/14">
            <Search size={15} className="shrink-0" />
            <input
              aria-label="搜索会话"
              placeholder="搜索会话"
              className="h-9 min-w-0 flex-1 bg-transparent text-sm text-foreground outline-none placeholder:text-muted-foreground/75"
              value={query}
              onChange={(e) => search(e.target.value)}
              onKeyDown={(e) => {
                if (e.key === 'Escape') search('');
              }}
            />
            {query && (
              <button
                type="button"
                className="grid size-6 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
                aria-label="清除搜索"
                onClick={() => search('')}
              >
                <X size={14} />
              </button>
            )}
          </div>
        </div>

        {/* 分类标签页（Telegram Folders 风格） */}
        <div
          role="tablist"
          aria-label="会话分类"
          className="flex shrink-0 items-center gap-1 border-b border-border/70 px-3"
        >
          {[
            { id: 'all' as const, label: '全部', count: items?.length ?? 0 },
            { id: 'direct' as const, label: '私聊', count: directCount },
            { id: 'group' as const, label: '群聊', count: groupCount },
          ].map(({ id, label, count }) => {
            const active = tab === id;
            return (
              <button
                key={id}
                role="tab"
                type="button"
                aria-selected={active}
                onClick={() => setTab(id)}
                className={cn(
                  'relative flex items-center gap-1.5 px-3 py-2.5 text-[13px] font-medium transition-colors',
                  active ? 'text-primary' : 'text-muted-foreground hover:text-foreground',
                )}
              >
                <span>{label}</span>
                {items && count > 0 && (
                  <span
                    className={cn(
                      'text-[11.5px] tabular-nums',
                      active ? 'text-primary/80' : 'text-muted-foreground/75',
                    )}
                  >
                    {count}
                  </span>
                )}
                {active && (
                  <span className="absolute inset-x-3 bottom-0 h-[2px] rounded-t-full bg-primary" />
                )}
              </button>
            );
          })}
        </div>

        {/* 会话列表 */}
        <div
          className="min-h-0 flex-1 overflow-y-auto overscroll-contain px-2 py-2"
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
            <div
              role="alert"
              className="m-2 rounded-2xl bg-destructive/10 p-3.5 text-sm text-destructive"
            >
              <p>{error}</p>
              <Button variant="link" className="mt-1 px-0" onClick={hub.refresh}>
                <RefreshCw size={14} />
                重试
              </Button>
            </div>
          ) : !items ? (
            <div className="space-y-1.5 p-1" role="status" aria-label="加载会话中…">
              {Array.from({ length: 6 }, (_, i) => (
                <div key={i} className="flex items-center gap-3 rounded-2xl px-2.5 py-2.5">
                  <div className="size-11 shrink-0 animate-pulse rounded-full bg-muted" />
                  <div className="flex-1 space-y-2">
                    <div className="h-3.5 w-28 animate-pulse rounded-full bg-muted" />
                    <div className="h-3 w-40 animate-pulse rounded-full bg-muted/75" />
                  </div>
                </div>
              ))}
            </div>
          ) : visible && visible.length === 0 ? (
            <div className="flex flex-col items-center justify-center px-4 py-12 text-center">
              <div className="grid size-12 place-items-center rounded-2xl bg-muted text-muted-foreground">
                <MessagesSquare size={22} />
              </div>
              <p role="status" className="mt-3 text-sm font-medium text-foreground">
                {query.trim()
                  ? '没有匹配的会话'
                  : tab === 'group'
                    ? '还没有加入群聊'
                    : tab === 'direct'
                      ? '还没有私聊会话'
                      : '暂无会话'}
              </p>
              {!query.trim() && (
                <div className="mt-4 flex flex-wrap justify-center gap-2">
                  {tab !== 'group' && (
                    <Button variant="outline" className="h-9 rounded-full px-4 text-xs" onClick={() => show('direct')}>
                      <MessageCirclePlus size={15} />
                      发起私聊
                    </Button>
                  )}
                  {tab !== 'direct' && (
                    <Button variant="outline" className="h-9 rounded-full px-4 text-xs" onClick={() => show('create')}>
                      <Users size={15} />
                      创建群聊
                    </Button>
                  )}
                </div>
              )}
            </div>
          ) : (
            <div className="space-y-0.5">
              {visible?.map((r) => {
                const active = !!room && roomKey(room) === roomKey(r);
                return (
                  <button
                    data-room
                    type="button"
                    key={roomKey(r)}
                    aria-current={active ? 'true' : undefined}
                    className={cn(
                      'relative flex w-full items-center gap-3 rounded-xl px-2.5 py-2.5 text-left transition-colors',
                      active
                        ? 'bg-[var(--chat-active)] text-[var(--chat-active-fg)] before:absolute before:top-2.5 before:bottom-2.5 before:left-0 before:w-[3px] before:rounded-r-full before:bg-primary'
                        : 'hover:bg-[var(--chat-hover)]',
                    )}
                    onClick={() => select(r)}
                  >
                    <EntityAvatar seed={r.id} name={r.name} group={r.group} size="md" />
                    <span className="min-w-0 flex-1">
                      <span className="flex items-baseline justify-between gap-2">
                        <span
                          className={cn(
                            'truncate text-[14.5px]',
                            active ? 'font-semibold' : 'font-medium',
                          )}
                        >
                          {r.name}
                        </span>
                        <span
                          className={cn(
                            'shrink-0 text-[11.5px] tabular-nums',
                            active ? 'text-[var(--chat-active-sub)]' : 'text-muted-foreground/85',
                          )}
                        >
                          {r.time ? stamp(r.time) : ''}
                        </span>
                      </span>
                      <span
                        className={cn(
                          'mt-0.5 block truncate text-[12.5px]',
                          active ? 'text-[var(--chat-active-sub)]' : 'text-muted-foreground',
                        )}
                      >
                        {r.group
                          ? `${r.count ?? 0} 名成员${r.autoClearDays ? ` · ${r.autoClearDays} 天清空` : ''}`
                          : r.time
                            ? '私聊对话'
                            : '暂无消息'}
                      </span>
                    </span>
                  </button>
                );
              })}
            </div>
          )}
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
        <div className="chat-canvas hidden min-w-0 flex-1 flex-col items-center justify-center p-8 text-center md:flex">
          <div className="tg-glass tg-animate-pop tg-float max-w-sm rounded-[26px] border border-border/60 px-8 py-9">
            <div className="mx-auto grid size-16 place-items-center rounded-[22px] bg-primary/14 text-primary">
              <MessagesSquare size={30} strokeWidth={1.7} />
            </div>
            <h2 className="mt-4 text-lg font-semibold">选择一个会话开始聊天</h2>
            <p className="mt-1.5 text-sm leading-6 text-muted-foreground">
              从左侧选择现有会话，或发起新的私聊与群聊对话。
            </p>
            <div className="mt-6 flex flex-wrap justify-center gap-2.5">
              <Button className="rounded-full px-5" onClick={() => show('direct')}>
                <MessageCirclePlus size={17} />
                发起私聊
              </Button>
              <Button variant="outline" className="rounded-full px-5" onClick={() => show('create')}>
                <Users size={17} />
                创建群聊
              </Button>
            </div>
          </div>
        </div>
      )}

      {dialog && <People mode={dialog} self={self} close={() => show(undefined)} enter={enter} />}
    </div>
  );
}
