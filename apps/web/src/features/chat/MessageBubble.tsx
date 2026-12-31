import { useEffect, useRef, useState, memo } from 'react';
import { Ellipsis, Flame } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { ApiError } from '@/core/api';
import { GroupError } from '@/core/megolm';
import type { Payload } from '@/core/messaging';
import { scheduleExpiry } from '@/core/policy';
import { explain } from '@/lib/account';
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
  gone: (id: string) => void;
  reload: () => void;
};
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
    [open, show] = useState(false),
    [attempt, retry] = useState(0);
  const alive = useRef(true),
    viewing = useRef(false),
    pending = useRef(false),
    retryAfterRead = useRef(false),
    hold = useRef<ReturnType<typeof setTimeout>>(undefined);
  const end = group ? chat.groups.deadline(id) : chat.deadline(id);
  function destroy() {
    viewing.current = false;
    gone(id);
    void (group ? chat.groups.destroyGroupMessage(m.groupId, id) : chat.destroy(id)).catch((e) => {
      if (!(e instanceof ApiError && e.code === 'MESSAGE_GONE'))
        hub.notify('销毁请求失败：' + explain(e));
    });
  }
  function close() {
    show(false);
    if (viewing.current && burn.mode === 'view_once') destroy();
  }
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
      clearTimeout(hold.current);
      if (viewing.current && burn.mode === 'view_once') destroy();
    };
  }, []);
  useEffect(() => {
    // 已解密消息由内核安排精确销毁；未查看、自己发送及共享计时也要在本地到期。
    const limit = Math.min(deadline(m), end ?? Infinity);
    if (!Number.isFinite(limit) || end === limit) return;
    return scheduleExpiry(limit, () => {
      if (!alive.current) return;
      if (burn.mode !== 'off' && viewing.current) destroy();
      else gone(id);
    });
  }, [m, end]);
  async function read(reveal = false) {
    if (pending.current) return;
    if (payload || initial) {
      if (reveal) show(true);
      return;
    }
    pending.current = true;
    wait(true);
    fail(false);
    try {
      const result = group
        ? await chat.groups.decryptGroupMessage(m)
        : reveal
          ? await chat.reveal(m)
          : await chat.receive(m);
      if (!result) {
        if (reveal) {
          gone(id);
          hub.notify('已销毁或已过期');
          reload();
        } else fail(true);
        return;
      }
      if (reveal) {
        viewing.current = true;
        if (!alive.current) {
          if (burn.mode === 'view_once') destroy();
          return;
        }
        show(true);
      }
      set(result);
    } catch (e) {
      if ((e instanceof ApiError || e instanceof GroupError) && e.code === 'MESSAGE_GONE') {
        gone(id);
        hub.notify('已销毁或已过期');
        reload();
      } else {
        fail(true);
        if (reveal) hub.notify(explain(e));
      }
    } finally {
      pending.current = false;
      wait(false);
      if (retryAfterRead.current) {
        retryAfterRead.current = false;
        if (alive.current) retry((n) => n + 1);
      }
    }
  }
  useEffect(() => {
    if (burn.mode !== 'off' || initial || payload) return;
    // 同步完成时若上次解密尚未结束，保留一次重试，避免丢掉 revision。
    if (pending.current) retryAfterRead.current = true;
    else void read();
  }, [attempt, revision]);
  async function sync() {
    wait(true);
    try {
      if (group) await chat.groups.syncGroupSessionKeys(m.groupId);
      fail(false);
      retry((n) => n + 1);
    } catch (e) {
      hub.notify(explain(e));
    } finally {
      wait(false);
    }
  }
  const body = initial ?? payload;
  return (
    <article className={cn('group flex min-w-0 items-center gap-1', mine && 'flex-row-reverse')}>
      <div className={cn('min-w-0 max-w-[82%] md:max-w-[76%]', mine && 'text-right')}>
        <div className="mb-1 text-xs text-muted-foreground">
          {name} ·{' '}
          <time dateTime={m.createdAt} title={new Date(m.createdAt).toLocaleString()}>
            {stamp(m.createdAt)}
          </time>
        </div>
        <div
          className={cn(
            'inline-block max-w-full rounded-2xl px-3.5 py-2.5 text-left shadow-xs',
            mine ? 'rounded-tr-sm bg-accent' : 'rounded-tl-sm bg-card',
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
              className="block min-h-11 text-left"
              disabled={busy || (!group && mine)}
              onClick={() => void read(true)}
            >
              <span className="flex items-center gap-2 font-medium text-primary">
                <Flame size={18} />
                阅后即焚消息
              </span>
              <span className="mt-1 block text-xs text-muted-foreground">
                {group ? '全群共享 · ' : ''}
                {burnLabel(burn)}
              </span>
              <span className="mt-2 block text-sm">
                {!group && mine
                  ? m.revealedAt
                    ? '对方已查看'
                    : '等待对方查看'
                  : busy
                    ? '正在解密…'
                    : '点击查看'}
              </span>
            </button>
          ) : body ? (
            <Content payload={body} />
          ) : !failed ? (
            <span className="text-sm text-muted-foreground">正在解密…</span>
          ) : null}
          {failed && !body && (
            <div className="text-sm">
              {group ? '无法解密，密钥可能未同步' : '本机无法解密此消息'}
              <Button disabled={busy} variant="link" onClick={() => void sync()}>
                {group ? '同步密钥' : '重试'}
              </Button>
            </div>
          )}
        </div>
      </div>
      {mine && (
        <Button
          className="mt-4 shrink-0 px-0 text-muted-foreground md:opacity-0 md:group-hover:opacity-100 md:focus-visible:opacity-100"
          variant="ghost"
          aria-label="撤回消息"
          onClick={() => ask(true)}
        >
          <Ellipsis />
        </Button>
      )}
      {recall && (
        <Panel
          title="撤回这条消息？"
          hint="其他设备也将收到删除通知。"
          close={() => ask(false)}
          danger
          label="撤回"
          submit={async () => {
            if (group) await chat.groups.recallGroupMessage(m.groupId, id);
            else await chat.recall(id);
            hub.refresh();
          }}
        />
      )}
      {open && payload && (
        <Viewer payload={payload} close={close} end={burn.mode === 'seconds' ? end : null} />
      )}
    </article>
  );
});
function Viewer({
  payload,
  close,
  end,
}: {
  payload: Payload;
  close: () => void;
  end: number | null;
}) {
  const [now, tick] = useState(Date.now);
  useEffect(() => {
    const timer = end ? setInterval(() => tick(Date.now()), 250) : undefined;
    // 仅压入不含消息信息的历史项，让系统返回键和侧滑也触发关闭。
    const marker = crypto.randomUUID();
    history.pushState({ viewer: marker }, '');
    window.addEventListener('popstate', close);
    window.addEventListener('pagehide', close);
    return () => {
      clearInterval(timer);
      window.removeEventListener('popstate', close);
      window.removeEventListener('pagehide', close);
      if (history.state?.viewer === marker) history.back();
    };
  }, []);
  const remaining = end ? Math.max(0, Math.ceil((end - now) / 1000)) : null;
  return (
    <Panel title="阅后即焚消息" hint="无法阻止截图或录屏，请保护消息内容。" close={close}>
      <strong className="text-center text-xl tabular-nums text-destructive">
        {remaining === null ? '关闭后立即销毁' : `${remaining} 秒后销毁`}
      </strong>
      {remaining !== 0 && <Content payload={payload} burn />}
      <Button onClick={close}>{remaining === null ? '关闭并销毁' : '关闭'}</Button>
    </Panel>
  );
}
