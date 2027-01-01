import { useEffect, useState } from 'react';
import { Copy, Link2, RefreshCw, Ticket } from 'lucide-react';
import {
  INVITE_DEFAULT_EXPIRES_SECONDS,
  INVITE_MAX_EXPIRES_SECONDS,
  INVITE_MAX_USES,
  type InviteInfo,
} from '@seplex/shared';
import { api } from '@/lib/device';
import { explain, formatDateTime } from '@/lib/account';
import { cn } from '@/lib/utils';
import { Button } from './ui/button';
import { Label } from './ui/label';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from './ui/sheet';
import { Skeleton } from './ui/skeleton';
import { Toast } from './ui/toast';

function statusOf(invite: InviteInfo, now: number) {
  if (invite.revokedAt) return '已吊销';
  if (invite.remainingUses === 0) return '已用完';
  return Date.parse(invite.expiresAt) <= now ? '已过期' : '有效';
}

export function Invites() {
  const [items, setItems] = useState<InviteInfo[]>(),
    [seconds, setSeconds] = useState(INVITE_DEFAULT_EXPIRES_SECONDS),
    [uses, setUses] = useState('1'),
    [minutes, setMinutes] = useState('30'),
    [open, setOpen] = useState<boolean>(),
    [target, setTarget] = useState<InviteInfo>(),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [fresh, setFresh] = useState(''),
    [now, setNow] = useState(Date.now);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => setNow(Date.now()), 10000);
    return () => window.clearInterval(timer);
  }, []);

  useEffect(() => {
    if (!fresh) return;
    const item = document.querySelector(`[data-invite-id="${CSS.escape(fresh)}"]`);
    item?.scrollIntoView({ block: 'center' });
  }, [fresh, items]);

  async function refresh(revokingId?: string) {
    setBusy(true);
    setError('');
    try {
      const [{ invites }, status] = await Promise.all([api.invites(), api.setupStatus()]);
      setOpen(status.publicRegistration);
      setItems(invites);
      setNow(Date.now());
      if (revokingId) {
        // 邀请可能在确认期间被使用，不能仅凭 DELETE 的 204 判断吊销成功。
        const result = invites.find((item) => item.id === revokingId);
        if (result?.revokedAt) setNotice('邀请已吊销');
        else setError(result?.usedAt ? '邀请已被使用，无法吊销' : '未能确认吊销结果，请刷新');
      }
    } catch (e) {
      setError(`${revokingId ? '请刷新确认吊销结果' : '邀请列表加载失败'}：${explain(e)}`);
    } finally {
      setBusy(false);
    }
  }

  async function toggleRegistration() {
    if (busy || open === undefined) return;
    setBusy(true);
    setError('');
    try {
      const { publicRegistration } = await api.setRegistration(!open);
      setOpen(publicRegistration);
      setNotice(publicRegistration ? '已开启公开注册' : '已关闭公开注册');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }

  async function save(invite?: InviteInfo) {
    if (busy) return;
    setBusy(true);
    setError('');
    try {
      if (invite) {
        await api.revokeInvite(invite.id);
        setTarget(undefined);
        setItems((list) => list?.filter((item) => item.id !== invite.id));
      } else {
        const duration = seconds || Number(minutes) * 60;
        const { invite: created } = await api.createInvite(duration, Number(uses));
        // 即使随后的列表刷新失败，也保留本次创建的分享信息。
        setItems((list) => [
          { ...created, usedAt: null, usedBy: null, revokedAt: null },
          ...(list ?? []),
        ]);
        setFresh(created.id);
        setNotice('邀请已创建，请私下分享给受邀人');
      }
      await refresh(invite?.id);
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }

  async function copy(value: string, label: string) {
    try {
      await navigator.clipboard.writeText(value);
      setNotice(`${label}已复制`);
    } catch {
      setNotice(`无法访问剪贴板，请选中${label}手动复制`);
    }
  }

  const alert = error && (
    <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
      {error}
    </p>
  );

  return (
    <div className="grid max-w-3xl min-w-0 divide-y divide-border/75">
      <div className="flex items-center justify-between gap-4 pb-6">
        <div>
          <Label htmlFor="public-registration" className="text-sm font-medium">
            公开注册
          </Label>
          <p className="mt-0.5 text-xs text-muted-foreground">
            开启后，访问站点的用户无需邀请码即可直接创建普通账号。
          </p>
        </div>
        <input
          id="public-registration"
          type="checkbox"
          role="switch"
          className="h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-5 focus-visible:outline-2 focus-visible:outline-primary disabled:opacity-50"
          checked={open ?? false}
          disabled={busy || open === undefined}
          onChange={() => void toggleRegistration()}
        />
      </div>
      <div className="min-w-0 pt-6">
        <div className="flex items-center justify-between pb-4">
          <h3 className="flex items-center gap-2 text-base font-semibold">
            <Ticket size={17} className="text-primary" />
            邀请管理
          </h3>
          <Button
            variant="ghost"
            className="size-8.5 min-h-0 min-w-0 rounded-full p-0 text-muted-foreground"
            aria-label="刷新邀请列表"
            disabled={busy}
            onClick={() => void refresh()}
          >
            <RefreshCw size={15} className={busy ? 'animate-spin' : undefined} />
          </Button>
        </div>
        <div className="space-y-4">
          <form
            className="flex flex-wrap items-end gap-3 border-b border-border/70 pb-5"
            onSubmit={(event) => {
              event.preventDefault();
              void save();
            }}
          >
            <div className="grid w-full gap-1.5 sm:w-28">
              <Label
                htmlFor="invite-uses"
                className="text-xs font-medium text-muted-foreground"
              >
                使用次数
              </Label>
              <input
                id="invite-uses"
                type="number"
                required
                min={1}
                max={INVITE_MAX_USES}
                value={uses}
                disabled={busy}
                className="h-10 w-full rounded-xl border border-input bg-card px-3 text-sm transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
                onChange={(e) => setUses(e.target.value)}
              />
            </div>
            <div className="grid min-w-32 flex-1 gap-1.5 sm:flex-none sm:basis-40">
              <Label
                htmlFor="invite-duration"
                className="text-xs font-medium text-muted-foreground"
              >
                有效期
              </Label>
              <select
                id="invite-duration"
                className="h-10 w-full rounded-xl border border-input bg-card px-3 text-sm transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
                value={seconds}
                disabled={busy}
                onChange={(e) => setSeconds(Number(e.target.value))}
              >
                <option value={3600}>1 小时</option>
                <option value={86400}>1 天</option>
                <option value={INVITE_DEFAULT_EXPIRES_SECONDS}>7 天</option>
                <option value={INVITE_MAX_EXPIRES_SECONDS}>30 天</option>
                <option value={0}>自定义</option>
              </select>
            </div>
            {seconds === 0 && (
              <div className="grid w-full gap-1.5 sm:w-36">
                <Label
                  htmlFor="invite-minutes"
                  className="text-xs font-medium text-muted-foreground"
                >
                  有效分钟数
                </Label>
                <div className="flex items-center gap-2">
                  <input
                    id="invite-minutes"
                    type="number"
                    required
                    min={1}
                    max={INVITE_MAX_EXPIRES_SECONDS / 60}
                    value={minutes}
                    disabled={busy}
                    className="h-10 w-full rounded-xl border border-input bg-card px-3 text-sm transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
                    onChange={(e) => setMinutes(e.target.value)}
                  />
                  <span className="shrink-0 text-xs text-muted-foreground">分钟</span>
                </div>
              </div>
            )}
            <Button disabled={busy} type="submit" className="h-10 w-full rounded-full px-5 sm:w-auto">
              {busy ? '处理中…' : '创建邀请'}
            </Button>
          </form>
          <p className="text-xs text-muted-foreground">每次成功注册消耗一次使用次数。</p>
          {!target && alert}
          {items === undefined && !error && (
            <ul aria-label="正在加载邀请" className="divide-y divide-border/70">
              {Array.from({ length: 2 }, (_, index) => (
                <li key={index} className="space-y-2 pt-4 pb-3 last:pb-0">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-5 w-64 max-w-[70%]" />
                    <Skeleton className="h-5 w-12 rounded-full" />
                  </div>
                  <Skeleton className="h-4 w-full" />
                  <div className="flex flex-wrap gap-2">
                    <Skeleton className="h-9 w-24 rounded-full" />
                    <Skeleton className="h-9 w-24 rounded-full" />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {!busy && !error && items?.length === 0 && (
            <p className="py-6 text-center text-sm text-muted-foreground">暂无邀请记录</p>
          )}
          {items && items.length > 0 && (
            <ul className="divide-y divide-border/70">
              {items.map((item) => {
                const status = statusOf(item, now);
                const link = `${location.origin}${location.pathname}#/register?invite=${encodeURIComponent(item.code)}`;
                return (
                  <li
                    key={item.id}
                    data-invite-id={item.id}
                    className="space-y-2.5 pt-4 pb-4 last:pb-0"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="min-w-0 rounded-lg bg-muted px-2 py-1 font-mono text-xs select-all break-all">
                        {item.code}
                      </code>
                      <span
                        className={cn(
                          'rounded-full px-2.5 py-0.5 text-xs font-medium',
                          status === '有效'
                            ? 'bg-success/12 text-success'
                            : status === '已吊销'
                              ? 'bg-destructive/12 text-destructive'
                              : 'bg-muted text-muted-foreground',
                        )}
                      >
                        {status}
                      </span>
                    </div>
                    {status === '有效' && (
                      <p className="text-xs text-muted-foreground">
                        注册链接：
                        <span className="select-all break-all font-medium text-primary">{link}</span>
                      </p>
                    )}
                    <div className="flex flex-wrap gap-x-4 gap-y-1 text-xs text-muted-foreground">
                      <span className="font-medium text-foreground">
                        剩余 {item.remainingUses} / {item.maxUses} 次
                      </span>
                      <span>创建于 {formatDateTime(item.createdAt)}</span>
                      <span>过期时间 {formatDateTime(item.expiresAt)}</span>
                      {item.usedAt && <span>使用于 {formatDateTime(item.usedAt)}</span>}
                      {item.revokedAt && <span>吊销于 {formatDateTime(item.revokedAt)}</span>}
                    </div>
                    <div className="flex flex-wrap gap-2">
                      {status === '有效' && (
                        <Button
                          variant="outline"
                          className="h-8.5 min-h-0 rounded-full px-3.5 text-xs"
                          onClick={() => void copy(link, '链接')}
                        >
                          <Link2 size={14} />
                          复制链接
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        className="h-8.5 min-h-0 rounded-full px-3.5 text-xs"
                        onClick={() => void copy(item.code, '邀请码')}
                      >
                        <Copy size={14} />
                        复制邀请码
                      </Button>
                      {(status === '有效' || status === '已过期') && (
                        <Button
                          variant="ghost"
                          className="h-8.5 min-h-0 rounded-full px-3.5 text-xs text-destructive hover:bg-destructive/10"
                          disabled={busy}
                          onClick={() => {
                            setError('');
                            setTarget(item);
                          }}
                        >
                          吊销
                        </Button>
                      )}
                    </div>
                  </li>
                );
              })}
            </ul>
          )}
        </div>
        <Sheet
          open={!!target}
          onOpenChange={(open) => {
            if (!open && !busy) {
              setTarget(undefined);
              setError('');
            }
          }}
        >
          <SheetContent>
            <SheetTitle>吊销邀请？</SheetTitle>
            <SheetDescription>
              吊销后，尾号为「{target?.code.slice(-6)}」的邀请码及注册链接将无法再用于注册。
            </SheetDescription>
            {alert}
            <div className="grid grid-cols-2 gap-3">
              <SheetClose asChild>
                <Button variant="outline" disabled={busy}>
                  取消
                </Button>
              </SheetClose>
              <Button variant="destructive" disabled={busy} onClick={() => void save(target)}>
                {busy ? '处理中…' : '确认吊销'}
              </Button>
            </div>
          </SheetContent>
        </Sheet>
        <Toast message={notice} onClose={() => setNotice('')} />
      </div>
    </div>
  );
}
