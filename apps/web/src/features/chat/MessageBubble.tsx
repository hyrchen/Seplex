import { useEffect, useRef, useState, memo } from 'react';
import { Ellipsis, Flame } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/core/api';
import { GroupError } from '@/core/megolm';
import type { Payload } from '@/core/messaging';
import { scheduleExpiry } from '@/core/policy';
import { explain, formatDateTime } from '@/lib/account';
import { cn } from '@/lib/utils';
import { Panel } from './Panel';
import { Content } from './Media';
import { burnLabel } from './Options';
import { deadline, stamp, type Hub, type Message } from './model';

type Props = {
  hub: Hub;
  m: Message;
  mine: boolean;
  name: string;
  initial?: Payload;
  revision: number;
  gone: (id: string, status?: 'destroyed' | 'recalled') => void;
  reload: () => void;
};
type Phase = 'closed' | 'preparing' | 'media' | 'confirming' | 'visible' | 'failed';
export const MessageBubble = memo(function MessageBubble({
  hub,
  m,
  mine,
  name,
  initial,
  revision,
  gone,
  reload,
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
        if (result) set(result);
        else fail(true);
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
  return (
    <article className="group flex min-w-0 items-start gap-3 rounded-xl px-1 py-1.5 transition-colors hover:bg-muted/35 md:px-2">
      <span
        aria-hidden
        className={cn(
          'grid size-9 shrink-0 place-items-center rounded-full text-sm font-medium',
          mine ? 'bg-primary text-primary-foreground' : 'bg-muted text-foreground',
        )}
      >
        {Array.from(name)[0]}
      </span>
      <div className="min-w-0 flex-1">
        <header className="mb-1 flex min-w-0 items-baseline gap-2">
          <strong className="truncate text-[13px] font-medium text-foreground">{name}</strong>
          <time
            className="shrink-0 text-xs tabular-nums text-muted-foreground/85"
            dateTime={m.createdAt}
            title={formatDateTime(m.createdAt)}
          >
            {stamp(m.createdAt)}
          </time>
          {mine && (
            <Button
              className="size-8 min-h-8 min-w-8 shrink-0 p-0 text-muted-foreground md:opacity-0 md:group-hover:opacity-100 md:focus:opacity-100 md:focus-visible:opacity-100"
              variant="ghost"
              aria-label="撤回消息"
              onClick={() => ask(true)}
            >
              <Ellipsis size={17} />
            </Button>
          )}
        </header>
        <div
          className={cn(
            'w-fit max-w-full text-[15px] leading-6',
            burn.mode === 'off' && body && 'rounded-2xl rounded-tl-md border px-3.5 py-2.5',
            burn.mode === 'off' &&
              body &&
              (mine ? 'border-primary/15 bg-accent' : 'border-border/70 bg-card'),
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
          {burn.mode !== 'off' ? (
            <button
              className="grid max-w-full gap-1 rounded-2xl rounded-tl-md border border-primary/20 bg-primary/5 px-4 py-3 text-left transition-colors enabled:hover:bg-primary/10"
              disabled={busy || (!group && mine)}
              onClick={() => void prepare()}
            >
              <span className="flex items-center gap-2 font-medium text-primary">
                <Flame size={17} />
                阅后即焚消息
              </span>
              <span className="text-xs text-muted-foreground">
                {timed ? <Countdown end={limit} /> : burnLabel(burn)}
              </span>
              <span className="text-sm">
                {!group && mine ? (m.revealedAt ? '对方已查看' : '等待对方查看') : '点击查看'}
              </span>
            </button>
          ) : body ? (
            <Content payload={body} />
          ) : !failed ? (
            <span className="text-sm text-muted-foreground">正在解密…</span>
          ) : (
            <div className="text-sm text-muted-foreground">
              {group ? '无法解密，密钥可能未同步' : '本机无法解密此消息'}
              <Button disabled={busy} variant="link" onClick={() => void sync()}>
                {group ? '同步密钥' : '重试'}
              </Button>
            </div>
          )}
        </div>
      </div>
      {recall && (
        <Panel
          title="撤回这条消息？"
          hint="其他设备也将收到撤回通知。"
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
            <strong className="text-center text-lg text-destructive">
              <Countdown end={limit} />
            </strong>
          )}
          {phase === 'failed' ? (
            <>
              <p role="alert" className="text-sm text-destructive">
                {error}
              </p>
              <Button onClick={() => void prepare()}>重试</Button>
            </>
          ) : (
            <>
              {phase !== 'visible' && (
                <p role="status" className="text-center text-sm text-muted-foreground">
                  {phase === 'preparing'
                    ? '正在解密…'
                    : phase === 'media'
                      ? '正在准备媒体…'
                      : '正在确认查看…'}
                </p>
              )}
              {phase === 'visible' && burn.mode === 'view_once' && (
                <strong className="text-center text-destructive">关闭后立即销毁</strong>
              )}
              {payload && (payload.type !== 'text' || phase === 'visible') && (
                <Content
                  payload={payload}
                  concealed={phase !== 'visible'}
                  onReady={() => {
                    if (phase === 'media') void confirm(token);
                  }}
                />
              )}
            </>
          )}
          <Button variant="outline" onClick={close}>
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
