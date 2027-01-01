import { useEffect, useState } from 'react';
import { RefreshCw, Ticket } from 'lucide-react';
import {
  INVITE_DEFAULT_EXPIRES_SECONDS,
  INVITE_MAX_EXPIRES_SECONDS,
  INVITE_MAX_USES,
  type InviteInfo,
} from '@seplex/shared';
import { api } from '@/lib/device';
import { explain, formatDateTime } from '@/lib/account';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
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
    <p role="alert" className="text-sm text-destructive">
      {error}
    </p>
  );
  return (
    <>
      <Card className="flex items-center justify-between gap-4 p-5">
        <div>
          <Label htmlFor="public-registration" className="text-base font-semibold">
            公开注册
          </Label>
          <p className="mt-1 text-sm text-muted-foreground">开启后无需邀请码即可注册。</p>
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
      </Card>
      <Card className="min-w-0">
        <CardHeader className="flex items-center justify-between pt-5">
          <CardTitle className="flex items-center gap-2 text-base font-semibold">
            <Ticket size={18} className="text-muted-foreground" />
            邀请管理
          </CardTitle>
          <Button
            variant="ghost"
            className="px-0"
            aria-label="刷新邀请列表"
            disabled={busy}
            onClick={() => void refresh()}
          >
            <RefreshCw className={busy ? 'animate-spin' : undefined} />
          </Button>
        </CardHeader>
        <CardContent className="space-y-4 pt-1">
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
                className="text-[13px] font-normal text-muted-foreground"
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
                className="h-11 w-full rounded-lg border border-input bg-card px-3 text-base transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
                onChange={(e) => setUses(e.target.value)}
              />
            </div>
            <div className="grid min-w-32 flex-1 gap-1.5 sm:flex-none sm:basis-40">
              <Label
                htmlFor="invite-duration"
                className="text-[13px] font-normal text-muted-foreground"
              >
                有效期
              </Label>
              <select
                id="invite-duration"
                className="h-11 w-full rounded-lg border border-input bg-card px-2.5 text-base transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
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
                  className="text-[13px] font-normal text-muted-foreground"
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
                    className="h-11 w-full rounded-lg border border-input bg-card px-3 text-base transition-colors focus-visible:border-primary focus-visible:ring-2 focus-visible:ring-primary/15 focus-visible:outline-none disabled:opacity-55"
                    onChange={(e) => setMinutes(e.target.value)}
                  />
                  <span className="shrink-0 text-sm text-muted-foreground">分钟</span>
                </div>
              </div>
            )}
            <Button disabled={busy} type="submit" className="w-full sm:w-auto">
              {busy ? '处理中…' : '创建邀请'}
            </Button>
          </form>
          <p className="text-sm text-muted-foreground">每次注册消耗一次使用次数。</p>
          {!target && alert}
          {items === undefined && !error && (
            <ul aria-label="正在加载邀请" className="divide-y">
              {Array.from({ length: 2 }, (_, index) => (
                <li key={index} className="space-y-2 pt-4 pb-3 last:pb-0">
                  <div className="flex items-center gap-2">
                    <Skeleton className="h-5 w-64 max-w-[70%]" />
                    <Skeleton className="h-4 w-8" />
                  </div>
                  <Skeleton className="h-4 w-full" />
                  <div className="flex flex-wrap gap-x-5 gap-y-1">
                    <Skeleton className="h-5 w-24" />
                    <Skeleton className="h-4 w-32" />
                    <Skeleton className="h-4 w-36" />
                  </div>
                  <div className="flex flex-wrap gap-2">
                    <Skeleton className="h-11 w-24 rounded-lg" />
                    <Skeleton className="h-11 w-24 rounded-lg" />
                  </div>
                </li>
              ))}
            </ul>
          )}
          {!busy && !error && items?.length === 0 && (
            <p className="py-4 text-center text-sm text-muted-foreground">暂无邀请</p>
          )}
          {items && items.length > 0 && (
            <ul className="divide-y">
              {items.map((item) => {
                const status = statusOf(item, now);
                const link = `${location.origin}${location.pathname}#/register?invite=${encodeURIComponent(item.code)}`;
                return (
                  <li
                    key={item.id}
                    data-invite-id={item.id}
                    className="space-y-2 pt-4 pb-3 last:pb-0"
                  >
                    <div className="flex flex-wrap items-center gap-2">
                      <code className="min-w-0 select-all break-all">{item.code}</code>
                      <span
                        className={
                          status === '有效'
                            ? 'text-sm text-muted-foreground'
                            : 'text-sm text-destructive'
                        }
                      >
                        {status}
                      </span>
                    </div>
                    {status === '有效' && (
                      <p className="text-sm">
                        注册链接：<span className="select-all break-all text-primary">{link}</span>
                      </p>
                    )}
                    <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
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
                          className="px-3"
                          onClick={() => void copy(link, '链接')}
                        >
                          复制链接
                        </Button>
                      )}
                      <Button
                        variant="outline"
                        className="px-3"
                        onClick={() => void copy(item.code, '邀请码')}
                      >
                        复制邀请码
                      </Button>
                      {(status === '有效' || status === '已过期') && (
                        <Button
                          variant="ghost"
                          className="px-3 text-destructive"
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
        </CardContent>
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
      </Card>
    </>
  );
}
