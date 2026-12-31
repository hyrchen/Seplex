import { useEffect, useState } from 'react';
import { LogOut, MonitorSmartphone, RefreshCw, Timer, Trash2 } from 'lucide-react';
import { api, signOut, type Session, type Device } from '@/lib/device';
import { explain, retentionOptions, policyFromValue } from '@/lib/account';
import { Invites } from './invites';
import { Avatar, AvatarFallback } from './ui/avatar';
import { Badge } from './ui/badge';
import { Button } from './ui/button';
import { Card, CardHeader, CardTitle, CardContent } from './ui/card';
import { Label } from './ui/label';
import { Sheet, SheetContent, SheetTitle, SheetDescription, SheetClose } from './ui/sheet';
import { Skeleton } from './ui/skeleton';
import { Toast } from './ui/toast';

export function Settings({
  session,
  onReset,
}: {
  session: Session;
  onReset: (logout: boolean) => void;
}) {
  const { user, storage, deviceId } = session;
  const [devices, setDevices] = useState<Device[]>(),
    [preference, setPreference] = useState(0);
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const [action, setAction] = useState<Device | 'logout'>(),
    [reload, setReload] = useState(0);
  const logout = action === 'logout',
    local = logout || action?.id === deviceId;
  useEffect(() => {
    let active = true;
    setError('');
    setDevices(undefined);
    Promise.all([api.devices(), storage.preference()])
      .then(([result, policy]) => {
        if (!active) return;
        setDevices(result.devices);
        setPreference(policy?.mode === 'duration' ? policy.seconds : 0);
      })
      .catch((e) => {
        if (active) setError(explain(e));
      });
    return () => {
      active = false;
    };
  }, [reload, storage]);
  async function change(value: string) {
    setBusy(true);
    setError('');
    try {
      await storage.setPreference(policyFromValue(value));
      setPreference(Number(value));
      setNotice('已保存本机偏好');
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }
  async function confirm() {
    if (!action || busy) return;
    setBusy(true);
    setError('');
    try {
      if (logout) await signOut();
      else await api.revokeDevice(action.id);
      if (local) {
        onReset(logout);
        return;
      }
      setDevices((list) => list?.filter((d) => d.id !== action.id));
      setNotice('设备已移除');
      setAction(undefined);
    } catch (e) {
      setError(explain(e));
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="mx-auto w-full max-w-5xl p-4 pb-8 md:p-8 lg:p-10">
      <h1 className="mb-6 text-2xl font-semibold">设置</h1>
      <div className="grid items-start gap-5 lg:grid-cols-[minmax(16rem,2fr)_minmax(0,3fr)]">
        <div className="grid min-w-0 gap-5">
          <Card className="flex items-center gap-4 p-5">
            <Avatar>
              <AvatarFallback>{user.username[0]?.toUpperCase()}</AvatarFallback>
            </Avatar>
            <div className="min-w-0">
              <h2 className="font-semibold">{user.username}</h2>
              <p className="text-sm text-muted-foreground">
                {user.role === 'admin' ? '管理员' : '成员'}
              </p>
            </div>
          </Card>
          <Card className="space-y-3 p-5">
            <Label htmlFor="retention" className="flex items-center gap-2 text-base font-semibold">
              <Timer size={19} />
              默认消息保留时间
            </Label>
            <select
              id="retention"
              className="h-12 w-full rounded-lg border border-input bg-card px-3"
              disabled={busy || !devices}
              value={preference}
              onChange={(e) => void change(e.target.value)}
            >
              {retentionOptions.map(({ seconds, label }) => (
                <option key={seconds} value={seconds}>
                  {label}
                </option>
              ))}
            </select>
            <p className="text-sm text-muted-foreground">仅用于本机发送的新消息。</p>
          </Card>
        </div>
        <Card>
          <CardHeader className="flex items-center justify-between pt-3">
            <CardTitle className="flex items-center gap-2">
              <MonitorSmartphone size={20} />
              我的设备
            </CardTitle>
            <Button
              variant="ghost"
              aria-label="刷新设备"
              className="px-0"
              disabled={busy}
              onClick={() => setReload((n) => n + 1)}
            >
              <RefreshCw />
            </Button>
          </CardHeader>
          <CardContent className="pt-2 pb-2">
            {!devices && !error && <Skeleton className="mb-4 h-20" />}
            {error && !action && (
              <p className="py-3 text-sm text-destructive" role="alert">
                {error}
              </p>
            )}
            {devices?.length === 0 && <p className="py-4">没有已注册设备，请刷新页面。</p>}
            <ul className="divide-y">
              {devices?.map((device) => (
                <li key={device.id} className="flex items-center gap-2 py-4">
                  <div className="min-w-0 flex-1 space-y-1.5">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-medium">{device.name}</span>
                      {device.id === deviceId && <Badge>本机</Badge>}
                    </div>
                    <p className="text-sm text-muted-foreground">
                      创建于{' '}
                      {new Date(device.createdAt).toLocaleString('zh-CN', {
                        dateStyle: 'medium',
                        timeStyle: 'short',
                      })}
                    </p>
                    <p className="text-xs text-muted-foreground">
                      公钥{' '}
                      <code>
                        {device.identityKey.slice(0, 8)}…{device.identityKey.slice(-7, -1)}
                      </code>
                    </p>
                  </div>
                  <Button
                    disabled={busy}
                    variant="ghost"
                    className="shrink-0 px-0 text-destructive"
                    aria-label={`移除 ${device.name}`}
                    onClick={() => {
                      setError('');
                      setAction(device);
                    }}
                  >
                    <Trash2 />
                  </Button>
                </li>
              ))}
            </ul>
          </CardContent>
        </Card>
        {user.role === 'admin' && <Invites />}
        <Button
          disabled={busy}
          variant="outline"
          className="text-destructive"
          onClick={() => {
            setError('');
            setAction('logout');
          }}
        >
          <LogOut />
          退出登录
        </Button>
      </div>
      <Sheet
        open={!!action}
        onOpenChange={(open) => {
          if (!open && !busy) {
            setAction(undefined);
            setError('');
          }
        }}
      >
        <SheetContent>
          <SheetTitle>{logout ? '退出登录？' : local ? '移除本机？' : '移除设备？'}</SheetTitle>
          <SheetDescription>
            {logout
              ? '将清除本机密钥、消息和保留偏好，重新登录后无法恢复历史消息。'
              : local
                ? '将清除本机数据和密钥，需重新注册设备才能继续使用。'
                : `「${action?.name}」将无法再以此设备身份接收新消息。`}
          </SheetDescription>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <div className="grid grid-cols-2 gap-3">
            <SheetClose asChild>
              <Button variant="outline" disabled={busy}>
                取消
              </Button>
            </SheetClose>
            <Button disabled={busy} variant="destructive" onClick={() => void confirm()}>
              {busy ? '处理中…' : logout ? '确认退出' : '确认移除'}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <Toast message={notice} onClose={() => setNotice('')} />
    </div>
  );
}
