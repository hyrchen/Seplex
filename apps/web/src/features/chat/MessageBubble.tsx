import { useEffect, useRef, useState, memo } from 'react';
import { Check, CheckCheck, Eye, Flame, RotateCcw, Timer, Undo2 } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { EntityAvatar, senderNameColor } from '@/components/ui/entity-avatar';
import { ApiError } from '@/core/api';
import { GroupError } from '@/core/megolm';
import type { Payload } from '@/core/messaging';
import { scheduleExpiry } from '@/core/policy';
import { explain, formatDateTime } from '@/lib/account';
import { cn } from '@/lib/utils';
import { Panel } from './Panel';
import { Content } from './Media';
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
  showSender: boolean;
  showAvatar: boolean;
  reserveAvatar: boolean;
  groupedTop: boolean;
  groupedBottom: boolean;
  initial?: Payload;
  revision: number;
  gone: (id: string, status?: 'destroyed' | 'recalled') => void;
  reload: () => void;
  onResolved?: (id: string, payload: Payload) => void;
};

type Phase = 'closed' | 'preparing' | 'media' | 'confirming' | 'visible' | 'failed';

export const MessageBubble = memo(function MessageBubble({
  hub,
  m,
  mine,
  name,
  showSender,
  showAvatar,
  reserveAvatar,
  groupedTop,
  groupedBottom,
  initial,
  revision,
  gone,
  reload,
  onResolved,
}: Props) {
  const { chat } = hub,
    { id, burn } = m,
    group = 'groupId' in m;
  const [payload, set] = useState(initial),
    [failed, fail] = useState(false),
    [busy, wait] = useState(false),
    [recall, ask] = useState(false),
    [phase, show] = useState<Phase>('closed'),
    [error, report] = useState(''),
    [attempt, retry] = useState(0);
  const generation = useRef(0),
    viewing = useRef(false),
    confirming = useRef(false),
    hold = useRef<ReturnType<typeof setTimeout>>(undefined);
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
  }, [attempt, revision, initial, payload]);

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
      // 确认已发出后关闭，服务端仍可能成功；查看一次不能遗留已开启的会话。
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
  const isMedia = burn.mode === 'off' && body && body.type !== 'text';

  // Telegram 风格连续气泡动态圆角
  const bubbleRadius = mine
    ? cn(
        'rounded-[16px]',
        groupedTop && 'rounded-tr-[6px]',
        groupedBottom ? 'rounded-br-[6px]' : 'rounded-br-[4px]',
      )
    : cn(
        'rounded-[16px]',
        groupedTop && 'rounded-tl-[6px]',
        groupedBottom ? 'rounded-bl-[6px]' : 'rounded-bl-[4px]',
      );

  return (
    <article
      className={cn(
        'group relative flex min-w-0 items-end gap-2',
        mine ? 'justify-end' : 'justify-start',
        groupedTop ? 'mt-[3px]' : 'mt-3',
      )}
    >
      {/* 群聊对方头像：Telegram 风格贴底对齐，连续消息占位 */}
      {reserveAvatar && (
        <div className="w-8 shrink-0">
          {showAvatar && <EntityAvatar seed={m.senderId} name={name} size="xs" />}
        </div>
      )}

      {/* 自己消息左侧悬浮撤回操作（移动端通过长按气泡撤回，释放窄屏宽度） */}
      {mine && (
        <Button
          className="hidden size-7 min-h-0 min-w-0 shrink-0 rounded-full bg-card/85 p-0 text-muted-foreground shadow-xs backdrop-blur-sm transition-opacity hover:text-destructive md:inline-flex md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100 md:focus-visible:opacity-100"
          variant="ghost"
          aria-label="撤回消息"
          title="撤回消息"
          onClick={() => ask(true)}
        >
          <Undo2 size={14} />
        </Button>
      )}

      {/* 气泡主体 */}
      <div
        className={cn(
          'relative max-w-[88%] min-w-0 text-[15px] leading-[1.48] md:max-w-[min(84%,34rem)]',
          bubbleRadius,
          mine ? 'tg-bubble-out' : 'tg-bubble-in',
          isMedia ? 'p-1.5' : 'px-3.5 py-2',
        )}
        onContextMenu={(e) => {
          if (mine) {
            e.preventDefault();
            ask(true);
          }
        }}
        onPointerDown={(e) => {
          if (mine && e.pointerType === 'touch') hold.current = setTimeout(() => ask(true), 550);
        }}
        onPointerCancel={() => clearTimeout(hold.current)}
        onPointerMove={() => clearTimeout(hold.current)}
        onPointerUp={() => clearTimeout(hold.current)}
      >
        {showSender && (
          <div className={cn('mb-1 truncate text-[13px] font-semibold', isMedia && 'px-2 pt-1', senderNameColor(m.senderId))}>
            {name}
          </div>
        )}

        {burn.mode !== 'off' ? (
          <button
            type="button"
            className={cn(
              'flex w-full min-w-[13rem] items-center gap-3 rounded-xl px-1 py-0.5 text-left transition-opacity enabled:hover:opacity-85 disabled:cursor-default',
            )}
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
                {!group && mine ? (m.revealedAt ? '对方已查看' : '等待对方查看') : '点击解密查看'}
              </span>
            </span>
          </button>
        ) : body ? (
          <Content payload={body} inverse={mine} />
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
              className={cn(
                'h-auto min-h-0 px-1 py-0 text-xs',
                mine && 'dark:text-white',
              )}
              onClick={() => void sync()}
            >
              <RotateCcw size={12} />
              {group ? '同步密钥' : '重试'}
            </Button>
          </div>
        )}

        {/* 右下角元数据：定时微标 + 查看人数 + 秒级时间 + 单/双勾已读回执 */}
        <div
          className={cn(
            'mt-1 flex items-center justify-end gap-1.5 text-[11px] leading-none tabular-nums select-none',
            isMedia && 'px-1.5 pb-0.5',
            mine ? 'text-[var(--bubble-out-meta)]' : 'text-[var(--bubble-in-meta)]',
          )}
        >
          {m.expiresAt && (
            <span title={`将于 ${formatDateTime(m.expiresAt)} 自动删除`} className="inline-flex items-center">
              <Timer size={11} />
            </span>
          )}
          <span
            title={`已有 ${m.readCount} 人查看`}
            aria-label={`已查看 ${m.readCount} 人`}
            className="inline-flex items-center gap-0.5"
          >
            <Eye size={12} strokeWidth={2} aria-hidden="true" />
            <span>{m.readCount}</span>
          </span>
          <time dateTime={m.createdAt} title={formatDateTime(m.createdAt)}>
            {shortTime(m.createdAt)}
          </time>
          {mine &&
            (m.readCount >= 2 ? (
              <span title="已有他人查看" aria-label="已有他人查看" className="inline-flex items-center">
                <CheckCheck size={13.5} strokeWidth={2.3} aria-hidden="true" />
              </span>
            ) : (
              <span title="发送成功" aria-label="发送成功" className="inline-flex items-center">
                <Check size={12.5} strokeWidth={2.4} aria-hidden="true" />
              </span>
            ))}
        </div>
      </div>

      {recall && (
        <Panel
          title="撤回这条消息？"
          hint="撤回后，对方与其他设备都将同步移除该消息内容。"
          close={() => ask(false)}
          danger
          label="撤回"
          submit={async () => {
            if (group) await chat.groups.recallGroupMessage(m.groupId, id);
            else await chat.recall(id);
            gone(id, 'recalled');
            hub.refresh();
          }}
        />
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
          <Button variant="outline" className="w-full rounded-xl" onClick={close}>
            {phase !== 'visible' ? '取消' : burn.mode === 'view_once' ? '关闭并销毁' : '关闭'}
          </Button>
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
