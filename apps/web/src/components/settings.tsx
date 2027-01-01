import { useEffect, useState } from 'react';
import {
  LogOut,
  MonitorSmartphone,
  RefreshCw,
  Timer,
  Trash2,
  UserRound,
  Ticket,
  LayoutDashboard,
  HardDrive,
  SlidersHorizontal,
} from 'lucide-react';
import { api, signOut, type Session, type Device } from '@/lib/device';
import { explain, formatDateTime, retentionOptions, policyFromValue } from '@/lib/account';
import { AdminFiles, AdminOverview, AdminSystemSettings } from './admin';
import { Invites } from './invites';
import { Avatar, AvatarFallback } from './ui/avatar';
import { Button } from './ui/button';
import { Card, CardContent } from './ui/card';
import { Label } from './ui/label';
import { Sheet, SheetContent, SheetTitle, SheetDescription, SheetClose } from './ui/sheet';
import { Skeleton } from './ui/skeleton';
import { Toast } from './ui/toast';

export function Settings({
  session,
  onReset,
  onTitleChange,
}: {
  session: Session;
  onReset: (logout: boolean) => void;
  onTitleChange?: (title: string) => void;
}) {
  const { user, storage, deviceId } = session;
  const [section, setSection] = useState(user.role === 'admin' ? 'overview' : 'account');
  const sections = [
    { id: 'account', label: '账号与偏好', Icon: UserRound },
    { id: 'devices', label: '我的设备', Icon: MonitorSmartphone },
    ...(user.role === 'admin'
      ? [
          { id: 'overview', label: '管理概览', Icon: LayoutDashboard },
          { id: 'system', label: '系统设置', Icon: SlidersHorizontal },
          { id: 'files', label: '服务器文件', Icon: HardDrive },
          { id: 'invites', label: '注册与邀请', Icon: Ticket },
        ]
      : []),
  ];
  const [devices, setDevices] = useState<Device[]>(),
    [preference, setPreference] = useState(0);
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false);
  const [action, setAction] = useState<Device | 'logout'>(),
    [reload, setReload] = useState(0),
    [overviewReload, setOverviewReload] = useState(0);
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
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background md:flex-row">
      <div className="shrink-0 border-b border-border/70 bg-background md:w-[264px] md:border-r md:border-b-0">
        <h1 className="px-5 pt-5 pb-3 text-[17px] font-semibold">设置</h1>
        <nav aria-label="设置分类" className="flex gap-1 overflow-x-auto p-2 md:flex-col">
          {sections.map(({ id, label, Icon }) => (
            <Button
              key={id}
              variant="ghost"
              aria-current={section === id ? 'page' : undefined}
              className={`shrink-0 justify-start gap-2 transition-colors ${section === id ? 'bg-accent text-primary hover:bg-accent' : 'text-muted-foreground hover:bg-muted/70'}`}
              onClick={() => setSection(id)}
            >
              <Icon />
              {label}
            </Button>
          ))}
        </nav>
      </div>
      <div key={section} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto grid max-w-4xl gap-5 p-4 pb-28 [overflow-wrap:anywhere] md:p-8">
          <div className="flex items-center justify-between gap-3">
            <h2 className="text-xl font-semibold">
              {sections.find(({ id }) => id === section)?.label}
            </h2>
            {section === 'overview' && user.role === 'admin' && (
              <Button
                variant="outline"
                className="shrink-0 px-3"
                onClick={() => setOverviewReload((n) => n + 1)}
              >
                <RefreshCw />
                刷新
              </Button>
            )}
            {section === 'devices' && (
              <Button
                variant="ghost"
                aria-label="刷新设备"
                className="shrink-0 px-2 text-muted-foreground"
                disabled={busy}
                onClick={() => setReload((n) => n + 1)}
              >
                <RefreshCw />
              </Button>
            )}
          </div>
          {section === 'account' && (
            <div className="grid min-w-0 gap-5">
              {error && !action && (
                <p role="alert" className="text-sm text-destructive">
                  {error}
                </p>
              )}
              <Card className="flex items-center gap-4 border-0 bg-muted/45 p-5 shadow-none">
                <Avatar className="bg-primary text-lg font-medium text-primary-foreground">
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
                <Label
                  htmlFor="retention"
                  className="flex items-center gap-2 text-base font-semibold"
                >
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
          )}
          {section === 'devices' && (
            <Card>
              <CardContent className="pt-2 pb-2">
                {!devices && !error && <Skeleton className="mb-4 h-20" />}
                {error && !action && (
                  <p className="py-3 text-sm text-destructive" role="alert">
                    {error}
                  </p>
                )}
                {devices?.length === 0 && (
                  <p className="py-6 text-center text-sm text-muted-foreground">
                    没有已注册设备，请刷新页面。
                  </p>
                )}
                <ul className="divide-y">
                  {devices?.map((device) => (
                    <li key={device.id} className="flex items-center gap-2 py-4">
                      <div className="min-w-0 flex-1 space-y-1.5">
                        <div className="flex flex-wrap items-center gap-2">
                          <span className="font-medium">{device.name}</span>
                          {device.id === deviceId && (
                            <span className="text-xs text-muted-foreground">本机</span>
                          )}
                        </div>
                        <p className="text-sm text-muted-foreground">
                          创建于 {formatDateTime(device.createdAt)}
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
          )}
          {section === 'overview' && user.role === 'admin' && (
            <AdminOverview
              reloadKey={overviewReload}
              onRefresh={() => setOverviewReload((n) => n + 1)}
              onShowFiles={() => setSection('files')}
            />
          )}
          {section === 'system' && user.role === 'admin' && (
            <AdminSystemSettings onTitleChange={onTitleChange} />
          )}
          {section === 'files' && user.role === 'admin' && <AdminFiles />}
          {section === 'invites' && user.role === 'admin' && <Invites />}
          {section === 'account' && (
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
          )}
        </div>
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
          <SheetDescription className="text-pretty">
            {logout
              ? '清除本机密钥、消息和保留偏好后，将无法恢复历史消息。'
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
