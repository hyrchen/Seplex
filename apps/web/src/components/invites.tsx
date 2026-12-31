import { useEffect, useState } from 'react';
import { RefreshCw, Ticket } from 'lucide-react';
import {
  INVITE_DEFAULT_EXPIRES_SECONDS,
  INVITE_MAX_EXPIRES_SECONDS,
  type InviteInfo,
} from '@sepril/shared';
import { api } from '@/lib/device';
import { explain } from '@/lib/account';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardContent, CardHeader, CardTitle } from './ui/card';
import { Label } from './ui/label';
import { Sheet, SheetClose, SheetContent, SheetDescription, SheetTitle } from './ui/sheet';
import { Skeleton } from './ui/skeleton';
import { Toast } from './ui/toast';

const date = new Intl.DateTimeFormat('zh-CN', { dateStyle: 'medium', timeStyle: 'short' });

function statusOf(invite: InviteInfo, now: number) {
  if (invite.revokedAt) return '已吊销';
  if (invite.usedAt || invite.usedBy) return '已使用';
  return Date.parse(invite.expiresAt) <= now ? '已过期' : '有效';
}

export function Invites() {
  const [items, setItems] = useState<InviteInfo[]>(),
    [seconds, setSeconds] = useState(INVITE_DEFAULT_EXPIRES_SECONDS),
    [target, setTarget] = useState<InviteInfo>(),
    [busy, setBusy] = useState(true),
    [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [now, setNow] = useState(Date.now);

  useEffect(() => {
    void refresh();
    const timer = window.setInterval(() => setNow(Date.now()), 10000);
    return () => window.clearInterval(timer);
  }, []);

  async function refresh(revokingId?: string) {
    setBusy(true);
    setError('');
    try {
      const { invites } = await api.invites();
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
        const { invite: created } = await api.createInvite(seconds);
        // 即使随后的列表刷新失败，也保留本次创建的分享信息。
        setItems((list) => [
          { ...created, usedAt: null, usedBy: null, revokedAt: null },
          ...(list ?? []),
        ]);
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
    <Card className="lg:col-span-2">
      <CardHeader className="flex items-center justify-between pt-3">
        <CardTitle className="flex items-center gap-2">
          <Ticket size={20} />
          邀请管理
        </CardTitle>
        <Button
          variant="ghost"
          className="px-0"
          aria-label="刷新邀请列表"
          disabled={busy}
          onClick={() => void refresh()}
        >
          <RefreshCw />
        </Button>
      </CardHeader>
      <CardContent className="space-y-3 pt-2">
        <div className="flex flex-wrap items-center gap-3">
          <Label htmlFor="invite-duration">有效期</Label>
          <select
            id="invite-duration"
            className="h-11 min-w-0 flex-1 rounded-lg border border-input bg-card px-2 sm:max-w-44"
            value={seconds}
            disabled={busy}
            onChange={(e) => setSeconds(Number(e.target.value))}
          >
            <option value={3600}>1 小时</option>
            <option value={86400}>1 天</option>
            <option value={INVITE_DEFAULT_EXPIRES_SECONDS}>7 天</option>
            <option value={INVITE_MAX_EXPIRES_SECONDS}>30 天</option>
          </select>
          <Button disabled={busy} onClick={() => void save()}>
            创建邀请
          </Button>
        </div>
        <p className="text-sm text-muted-foreground">
          每个邀请仅能注册一次，请私下分享链接或邀请码。
        </p>
        {!target && alert}
        {busy && <Skeleton role="status" aria-label="正在处理邀请" className="h-12" />}
        {!busy && !error && items?.length === 0 && <p className="py-3">暂无邀请</p>}
        <ul className="divide-y">
          {items?.map((item) => {
            const status = statusOf(item, now);
            const link = `${location.origin}${location.pathname}#/register?invite=${encodeURIComponent(item.code)}`;
            return (
              <li key={item.id} className="space-y-2 pt-4 pb-3 last:pb-0">
                <div className="flex items-start gap-2">
                  <Badge className={status === '有效' ? '' : 'bg-muted text-muted-foreground'}>
                    {status}
                  </Badge>
                  <code className="min-w-0 select-all break-all">{item.code}</code>
                </div>
                {status === '有效' && (
                  <p className="text-sm">
                    注册链接：<span className="select-all break-all text-primary">{link}</span>
                  </p>
                )}
                <div className="flex flex-wrap gap-x-5 gap-y-1 text-sm text-muted-foreground">
                  <span>创建于 {date.format(new Date(item.createdAt))}</span>
                  <span>过期时间 {date.format(new Date(item.expiresAt))}</span>
                  {item.usedAt && <span>使用于 {date.format(new Date(item.usedAt))}</span>}
                  {item.revokedAt && <span>吊销于 {date.format(new Date(item.revokedAt))}</span>}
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
  );
}
