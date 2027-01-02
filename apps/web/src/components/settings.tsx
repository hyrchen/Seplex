import { useEffect, useRef, useState } from 'react';
import { usernameSchema, type MemberPermissions, type PublicUser } from '@seplex/shared';
import {
  Bell,
  Camera,
  Check,
  HardDrive,
  Image as ImageIcon,
  Info,
  Keyboard,
  Laptop,
  LayoutDashboard,
  LogOut,
  MessagesSquare,
  Monitor,
  MonitorSmartphone,
  Moon,
  Palette,
  Pencil,
  RefreshCw,
  ShieldCheck,
  SlidersHorizontal,
  Sun,
  Ticket,
  Trash2,
  UserRound,
  Users,
  Volume2,
  X,
} from 'lucide-react';
import { api, signOut, type Session, type Device } from '@/lib/device';
import {
  explain,
  formatDateTime,
  retentionOptions,
  policyFromValue,
  userDisplayName,
} from '@/lib/account';
import { useTheme, type ThemeMode } from '@/lib/theme';
import {
  ACCENT_PRESETS,
  FONT_SIZE_PRESETS,
  WALLPAPER_PRESETS,
  prepareWallpaperDataUrl,
  useAppearance,
  type AccentId,
  type FontSizeId,
} from '@/lib/chat-prefs';
import {
  disableWebPush,
  enableWebPush,
  getWebPushSubscribed,
  isWebPushSupported,
} from '@/lib/push';
import { cn } from '@/lib/utils';
import { Input } from './ui/input';
import {
  AdminAbout,
  AdminFiles,
  AdminGroups,
  AdminOverview,
  AdminPermissions,
  AdminSystemSettings,
  AdminUsers,
} from './admin';
import { Invites } from './invites';
import { Button } from './ui/button';
import { EntityAvatar, prepareAvatarBlob } from './ui/entity-avatar';
import { Label } from './ui/label';
import { Sheet, SheetContent, SheetTitle, SheetDescription, SheetClose } from './ui/sheet';
import { Skeleton } from './ui/skeleton';
import { Toast } from './ui/toast';

function SectionNavButton({
  label,
  Icon,
  active,
  onClick,
}: {
  label: string;
  Icon: typeof Sun;
  active: boolean;
  onClick: () => void;
}) {
  return (
    <button
      type="button"
      aria-current={active ? 'page' : undefined}
      className={cn(
        'relative flex h-9.5 shrink-0 items-center gap-2.5 rounded-xl px-3 text-[13.5px] transition-colors',
        active
          ? 'bg-[var(--chat-active)] font-medium text-[var(--chat-active-fg)] md:before:absolute md:before:top-2 md:before:bottom-2 md:before:left-0 md:before:w-[2.5px] md:before:rounded-r-full md:before:bg-primary'
          : 'font-normal text-muted-foreground hover:bg-[var(--chat-hover)] hover:text-foreground',
      )}
      onClick={onClick}
    >
      <Icon size={16} className={active ? 'text-primary' : 'text-muted-foreground/85'} />
      {label}
    </button>
  );
}

/**
 * 用户设置页（点击个人头像进入）：管理员与普通成员界面完全一致，仅管理个人资料、偏好与本机设备。
 */
export function UserProfilePage({
  session,
  onReset,
  onUserChange,
}: {
  session: Session;
  onReset: (logout: boolean) => void;
  onUserChange: (user: PublicUser) => void;
}) {
  const { user, storage, deviceId } = session;
  const { mode, setMode } = useTheme();
  const { prefs, update: updateAppearance } = useAppearance();
  const [section, setSection] = useState<'account' | 'appearance' | 'devices'>('account');
  const avatarPicker = useRef<HTMLInputElement>(null);
  const wallpaperPicker = useRef<HTMLInputElement>(null);

  const [username, setUsername] = useState(user.username);
  const [displayName, setDisplayName] = useState(user.displayName ?? '');
  const [bio, setBio] = useState(user.bio ?? '');
  const [profileBusy, setProfileBusy] = useState(false);
  const [curPwd, setCurPwd] = useState('');
  const [newPwd, setNewPwd] = useState('');
  const [confirmPwd, setConfirmPwd] = useState('');
  const [pwdBusy, setPwdBusy] = useState(false);

  useEffect(() => {
    setUsername(user.username);
    setDisplayName(user.displayName ?? '');
    setBio(user.bio ?? '');
  }, [user.username, user.displayName, user.bio]);

  const sections = [
    { id: 'account' as const, label: '个人资料与偏好', Icon: UserRound },
    { id: 'appearance' as const, label: '主题与壁纸', Icon: Palette },
    { id: 'devices' as const, label: '我的设备', Icon: MonitorSmartphone },
  ];

  const [devices, setDevices] = useState<Device[]>(),
    [preference, setPreference] = useState(0),
    [pushEnabled, setPushEnabled] = useState(false),
    [pushBusy, setPushBusy] = useState(false);
  const pushSupported = isWebPushSupported();

  useEffect(() => {
    let live = true;
    void getWebPushSubscribed().then((ok) => {
      if (live) setPushEnabled(ok);
    });
    return () => {
      live = false;
    };
  }, []);
  const [error, setError] = useState(''),
    [notice, setNotice] = useState(''),
    [busy, setBusy] = useState(false),
    [avatarBusy, setAvatarBusy] = useState(false);
  const [action, setAction] = useState<Device | 'logout' | 'revoke_others'>(),
    [reload, setReload] = useState(0),
    [renamingId, setRenamingId] = useState(''),
    [renameDraft, setRenameDraft] = useState(''),
    [renameBusy, setRenameBusy] = useState(false);
  const logout = action === 'logout',
    revokeOthers = action === 'revoke_others',
    local = logout || (typeof action === 'object' && action?.id === deviceId);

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

  async function uploadAvatar(file: File) {
    setAvatarBusy(true);
    setError('');
    try {
      const blob = await prepareAvatarBlob(file);
      const { user: updated } = await api.uploadMyAvatar(blob);
      onUserChange(updated);
      setNotice('个人头像已更新');
    } catch (e) {
      setError(explain(e));
    } finally {
      setAvatarBusy(false);
    }
  }

  async function removeAvatar() {
    setAvatarBusy(true);
    setError('');
    try {
      const { user: updated } = await api.deleteMyAvatar();
      onUserChange(updated);
      setNotice('已移除个人头像');
    } catch (e) {
      setError(explain(e));
    } finally {
      setAvatarBusy(false);
    }
  }

  async function saveProfile(e: React.FormEvent) {
    e.preventDefault();
    if (profileBusy) return;
    const nextUsername = username.trim();
    if (nextUsername !== user.username) {
      const parsed = usernameSchema.safeParse(nextUsername);
      if (!parsed.success) {
        setError(parsed.error.issues[0]?.message ?? '用户名格式不正确');
        return;
      }
    }
    setProfileBusy(true);
    setError('');
    try {
      const { user: updated } = await api.updateMyProfile({
        ...(nextUsername !== user.username ? { username: nextUsername } : {}),
        displayName: displayName.trim() || null,
        bio: bio.trim() || null,
      });
      onUserChange(updated);
      setNotice('个人资料已保存');
    } catch (err) {
      setError(explain(err));
    } finally {
      setProfileBusy(false);
    }
  }

  async function changePassword(e: React.FormEvent) {
    e.preventDefault();
    if (pwdBusy) return;
    if (!newPwd) {
      setError('请输入新密码');
      return;
    }
    if (newPwd !== confirmPwd) {
      setError('两次输入的新密码不一致');
      return;
    }
    setPwdBusy(true);
    setError('');
    try {
      await api.changeMyPassword({ currentPassword: curPwd, newPassword: newPwd });
      setCurPwd('');
      setNewPwd('');
      setConfirmPwd('');
      setNotice('密码已更新，其他设备登录会话已自动失效');
    } catch (err) {
      setError(explain(err));
    } finally {
      setPwdBusy(false);
    }
  }

  async function uploadWallpaper(file: File) {
    setError('');
    try {
      const dataUrl = await prepareWallpaperDataUrl(file);
      updateAppearance({ wallpaper: 'custom', customWallpaper: dataUrl });
      setNotice('已应用自定义聊天壁纸');
    } catch (err) {
      setError(explain(err));
    }
  }

  async function toggleDesktopNotify(enabled: boolean) {
    if (enabled && typeof Notification !== 'undefined' && Notification.permission === 'default') {
      const perm = await Notification.requestPermission().catch(() => 'denied');
      if (perm !== 'granted') {
        setNotice('浏览器未授予桌面通知权限');
        updateAppearance({ desktopNotify: false });
        return;
      }
    }
    updateAppearance({ desktopNotify: enabled });
    setNotice(enabled ? '已开启桌面通知' : '已关闭桌面通知');
  }

  async function toggleWebPush(enabled: boolean) {
    if (pushBusy) return;
    setPushBusy(true);
    setError('');
    try {
      if (enabled) {
        await enableWebPush();
        setPushEnabled(true);
        setNotice('已开启后台离线推送（关闭页面后仍可收到提醒）');
      } else {
        await disableWebPush();
        setPushEnabled(false);
        setNotice('已关闭后台离线推送');
      }
    } catch (e) {
      setError(explain(e));
    } finally {
      setPushBusy(false);
    }
  }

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
      else if (revokeOthers) {
        const res = await api.revokeOtherDevices();
        setDevices((list) => list?.filter((d) => d.id === deviceId));
        setNotice(
          res.removedCount > 0 ? `已注销 ${res.removedCount} 台其他设备` : '没有可注销的其他设备',
        );
        setAction(undefined);
        return;
      } else await api.revokeDevice(action.id);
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

  async function submitRename(id: string) {
    const trimmed = renameDraft.trim();
    if (!trimmed || renameBusy) return;
    setRenameBusy(true);
    setError('');
    try {
      const { device: updated } = await api.renameDevice(id, trimmed);
      setDevices((list) => list?.map((d) => (d.id === id ? { ...d, name: updated.name } : d)));
      setRenamingId('');
      setNotice('设备名称已更新');
    } catch (e) {
      setError(explain(e));
    } finally {
      setRenameBusy(false);
    }
  }

  const themeOptions: { value: ThemeMode; label: string; Icon: typeof Sun }[] = [
    { value: 'system', label: '跟随系统', Icon: Monitor },
    { value: 'light', label: '浅色', Icon: Sun },
    { value: 'dark', label: '深色', Icon: Moon },
  ];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background md:flex-row">
      <aside className="shrink-0 border-b border-border/80 bg-surface md:w-[252px] md:border-r md:border-b-0">
        <div className="hidden items-center gap-3 px-4 pt-4 pb-3 md:flex md:px-5 md:pt-5">
          <EntityAvatar seed={user.id} name={userDisplayName(user)} avatarId={user.avatarId} size="sm" />
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold leading-tight">{userDisplayName(user)}</h1>
            <p className="mt-0.5 truncate text-xs text-muted-foreground">@{user.username}</p>
          </div>
        </div>
        <nav
          aria-label="用户设置分类"
          className="no-scrollbar flex gap-1 overflow-x-auto px-3 py-2 md:flex-col md:px-3 md:pt-0 md:pb-4"
        >
          {sections.map(({ id, label, Icon }) => (
            <SectionNavButton
              key={id}
              label={label}
              Icon={Icon}
              active={section === id}
              onClick={() => setSection(id)}
            />
          ))}
        </nav>
      </aside>

      <div key={section} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto grid max-w-4xl gap-5 p-4 pb-24 [overflow-wrap:anywhere] md:gap-6 md:px-10 md:py-8 md:pb-28">
          <header className="flex items-center justify-between gap-3 border-b border-border/75 pb-3.5 md:pb-4">
            <h2 className="text-[20px] font-semibold tracking-[-0.025em] md:text-[22px]">
              {sections.find(({ id }) => id === section)?.label}
            </h2>
            {section === 'devices' && (
              <div className="flex items-center gap-2">
                {devices && devices.length > 1 && (
                  <Button
                    variant="outline"
                    disabled={busy}
                    className="h-8.5 min-h-0 rounded-xl border-destructive/35 px-3 text-xs text-destructive hover:bg-destructive/10"
                    onClick={() => {
                      setError('');
                      setAction('revoke_others');
                    }}
                  >
                    <LogOut size={13.5} />
                    注销所有其他设备
                  </Button>
                )}
                <Button
                  variant="ghost"
                  aria-label="刷新设备"
                  className="size-8.5 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground"
                  disabled={busy}
                  onClick={() => setReload((n) => n + 1)}
                >
                  <RefreshCw size={16} />
                </Button>
              </div>
            )}
          </header>

          {section === 'account' && (
            <div className="max-w-2xl divide-y divide-border/75">
              {error && !action && (
                <p role="alert" className="mb-4 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                  {error}
                </p>
              )}

              {/* 个人头像与资料 */}
              <div className="flex flex-wrap items-center gap-4 pb-6">
                <div className="relative">
                  <EntityAvatar
                    seed={user.id}
                    name={userDisplayName(user)}
                    avatarId={user.avatarId}
                    size="xl"
                  />
                  <input
                    ref={avatarPicker}
                    type="file"
                    accept="image/png,image/jpeg,image/webp"
                    className="sr-only"
                    aria-label="上传个人头像"
                    onChange={(e) => {
                      const f = e.target.files?.[0];
                      e.target.value = '';
                      if (f) void uploadAvatar(f);
                    }}
                  />
                </div>
                <div className="min-w-0 flex-1 space-y-2">
                  <div>
                    <h3 className="text-base font-semibold">{userDisplayName(user)}</h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      头像会在聊天消息、会话列表与群成员中展示（自动裁剪为正方形）。
                    </p>
                  </div>
                  <div className="flex flex-wrap items-center gap-2">
                    <Button
                      type="button"
                      variant="outline"
                      disabled={avatarBusy}
                      className="h-9 min-h-0 rounded-xl px-3.5 text-xs"
                      onClick={() => avatarPicker.current?.click()}
                    >
                      <Camera size={14} />
                      {avatarBusy ? '上传中…' : user.avatarId ? '更换头像' : '上传头像'}
                    </Button>
                    {user.avatarId && (
                      <Button
                        type="button"
                        variant="ghost"
                        disabled={avatarBusy}
                        className="h-9 min-h-0 rounded-xl px-3 text-xs text-muted-foreground hover:text-destructive"
                        onClick={() => void removeAvatar()}
                      >
                        移除头像
                      </Button>
                    )}
                  </div>
                </div>
              </div>

              {/* 用户名、显示昵称与简介 */}
              <form onSubmit={(e) => void saveProfile(e)} className="grid gap-4 py-6">
                <div className="grid gap-4 sm:grid-cols-2">
                  <div className="space-y-1.5">
                    <Label htmlFor="profile-username" className="text-sm font-medium">
                      登录用户名
                    </Label>
                    <Input
                      id="profile-username"
                      minLength={3}
                      maxLength={32}
                      required
                      autoComplete="username"
                      disabled={profileBusy}
                      value={username}
                      onChange={(e) => setUsername(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      3–32 位字母、数字或下划线，用于登录与 @提及。
                    </p>
                  </div>
                  <div className="space-y-1.5">
                    <Label htmlFor="profile-display-name" className="text-sm font-medium">
                      显示昵称
                    </Label>
                    <Input
                      id="profile-display-name"
                      maxLength={48}
                      placeholder={username.trim() || user.username}
                      disabled={profileBusy}
                      value={displayName}
                      onChange={(e) => setDisplayName(e.target.value)}
                    />
                    <p className="text-xs text-muted-foreground">
                      留空则显示登录用户名 @{username.trim() || user.username}。
                    </p>
                  </div>
                </div>
                <div className="space-y-1.5">
                  <Label htmlFor="profile-bio" className="text-sm font-medium">
                    个人简介
                  </Label>
                  <Input
                    id="profile-bio"
                    maxLength={200}
                    placeholder="写一句签名或简介…"
                    disabled={profileBusy}
                    value={bio}
                    onChange={(e) => setBio(e.target.value)}
                  />
                  <p className="text-xs text-muted-foreground">
                    展示在联系人与群成员详情栏中。
                  </p>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    disabled={
                      profileBusy ||
                      (username.trim() === user.username &&
                        displayName.trim() === (user.displayName ?? '') &&
                        bio.trim() === (user.bio ?? ''))
                    }
                    className="h-9 min-h-0 rounded-xl px-4 text-xs"
                  >
                    {profileBusy ? '保存中…' : '保存资料'}
                  </Button>
                </div>
              </form>

              {/* 通知与提示音 */}
              <div className="grid gap-4 py-6">
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-start gap-2.5">
                    <Bell size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
                    <div>
                      <Label htmlFor="pref-notify" className="text-sm font-medium">
                        浏览器桌面通知
                      </Label>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        页面位于后台时，未免打扰会话的新消息弹出系统提醒。
                      </p>
                    </div>
                  </div>
                  <input
                    id="pref-notify"
                    type="checkbox"
                    role="switch"
                    checked={prefs.desktopNotify}
                    onChange={(e) => void toggleDesktopNotify(e.target.checked)}
                    className="h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-5"
                  />
                </div>
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-start gap-2.5">
                    <MonitorSmartphone size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
                    <div>
                      <Label htmlFor="pref-webpush" className="text-sm font-medium">
                        后台离线推送（PWA / Web Push）
                      </Label>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        {pushSupported
                          ? '关闭网页标签后仍可接收加密消息提醒（推送内容不含任何消息明文）。'
                          : '需要 HTTPS（或 localhost）且浏览器支持 Service Worker Push。'}
                      </p>
                    </div>
                  </div>
                  <input
                    id="pref-webpush"
                    type="checkbox"
                    role="switch"
                    disabled={!pushSupported || pushBusy}
                    checked={pushEnabled}
                    onChange={(e) => void toggleWebPush(e.target.checked)}
                    className="h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-5 disabled:cursor-not-allowed disabled:opacity-50"
                  />
                </div>
                <div className="flex items-center justify-between gap-4">
                  <div className="flex items-start gap-2.5">
                    <Volume2 size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
                    <div>
                      <Label htmlFor="pref-sound" className="text-sm font-medium">
                        新消息提示音
                      </Label>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        收到非免打扰会话消息时播放轻柔提示音。
                      </p>
                    </div>
                  </div>
                  <input
                    id="pref-sound"
                    type="checkbox"
                    role="switch"
                    checked={prefs.soundEnabled}
                    onChange={(e) => updateAppearance({ soundEnabled: e.target.checked })}
                    className="h-6 w-11 shrink-0 cursor-pointer appearance-none rounded-full bg-input p-0.5 transition-colors before:block before:size-5 before:rounded-full before:bg-white before:shadow-sm before:transition-transform checked:bg-primary checked:before:translate-x-5"
                  />
                </div>
                <div className="grid gap-3 pt-2 sm:grid-cols-[1fr_auto] sm:items-center">
                  <div className="flex items-start gap-2.5">
                    <Keyboard size={16} className="mt-0.5 shrink-0 text-muted-foreground" />
                    <div>
                      <span className="text-sm font-medium">发送消息快捷键</span>
                      <p className="mt-0.5 text-xs text-muted-foreground">
                        控制桌面端输入框按 Enter 时的默认行为。
                      </p>
                    </div>
                  </div>
                  <div className="inline-grid grid-cols-2 gap-1 rounded-xl bg-muted/85 p-1">
                    {[
                      { value: 'enter' as const, label: 'Enter 发送' },
                      { value: 'ctrl_enter' as const, label: 'Ctrl+Enter 发送' },
                    ].map((opt) => {
                      const active = prefs.sendKey === opt.value;
                      return (
                        <button
                          key={opt.value}
                          type="button"
                          aria-pressed={active}
                          onClick={() => updateAppearance({ sendKey: opt.value })}
                          className={cn(
                            'inline-flex h-8 items-center justify-center rounded-[8px] px-3 text-xs font-medium transition-all',
                            active
                              ? 'bg-background text-foreground shadow-xs'
                              : 'text-muted-foreground hover:text-foreground',
                          )}
                        >
                          {opt.label}
                        </button>
                      );
                    })}
                  </div>
                </div>
              </div>

              {/* 默认消息保留时间 */}
              <div className="grid gap-3 py-6 sm:grid-cols-[1fr_14rem] sm:items-center">
                <div>
                  <Label htmlFor="retention" className="text-sm font-medium">
                    默认消息保留时间
                  </Label>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    仅作用于本机此后发送的新消息。
                  </p>
                </div>
                <select
                  id="retention"
                  className="h-10 w-full rounded-xl border border-transparent bg-muted/75 px-3 text-sm transition-colors hover:bg-muted focus-visible:border-primary/60 focus-visible:bg-background focus-visible:ring-2 focus-visible:ring-primary/14 focus-visible:outline-none"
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
              </div>

              {/* 修改密码 */}
              <form onSubmit={(e) => void changePassword(e)} className="grid gap-4 py-6">
                <div>
                  <h3 className="text-sm font-medium">修改登录密码</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    修改密码后，当前设备保持登录，该账号在其他设备的会话将自动失效。
                  </p>
                </div>
                <div className="grid gap-3 sm:grid-cols-3">
                  <div className="space-y-1">
                    <Label htmlFor="pwd-current" className="text-xs font-medium text-muted-foreground">
                      当前密码
                    </Label>
                    <Input
                      id="pwd-current"
                      type="password"
                      autoComplete="current-password"
                      disabled={pwdBusy}
                      value={curPwd}
                      onChange={(e) => setCurPwd(e.target.value)}
                      placeholder="输入当前密码"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pwd-new" className="text-xs font-medium text-muted-foreground">
                      新密码
                    </Label>
                    <Input
                      id="pwd-new"
                      type="password"
                      autoComplete="new-password"
                      disabled={pwdBusy}
                      value={newPwd}
                      onChange={(e) => setNewPwd(e.target.value)}
                      placeholder="输入新密码"
                    />
                  </div>
                  <div className="space-y-1">
                    <Label htmlFor="pwd-confirm" className="text-xs font-medium text-muted-foreground">
                      确认新密码
                    </Label>
                    <Input
                      id="pwd-confirm"
                      type="password"
                      autoComplete="new-password"
                      disabled={pwdBusy}
                      value={confirmPwd}
                      onChange={(e) => setConfirmPwd(e.target.value)}
                      placeholder="再次输入新密码"
                    />
                  </div>
                </div>
                <div className="flex justify-end">
                  <Button
                    type="submit"
                    variant="outline"
                    disabled={pwdBusy || !curPwd || !newPwd || !confirmPwd}
                    className="h-9 min-h-0 rounded-xl px-4 text-xs"
                  >
                    {pwdBusy ? '更新中…' : '更新密码'}
                  </Button>
                </div>
              </form>

              {/* 退出登录 */}
              <div className="flex flex-wrap items-center justify-between gap-4 pt-6">
                <div>
                  <h3 className="text-sm font-medium text-destructive">退出登录并清除本机数据</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    清除本机状态与本地消息副本后，重新登录无法恢复本机历史。
                  </p>
                </div>
                <Button
                  disabled={busy}
                  variant="outline"
                  className="h-9 min-h-0 rounded-xl border-destructive/35 px-3.5 text-xs text-destructive hover:bg-destructive/10"
                  onClick={() => {
                    setError('');
                    setAction('logout');
                  }}
                >
                  <LogOut size={14} />
                  退出登录
                </Button>
              </div>
            </div>
          )}

          {section === 'appearance' && (
            <div className="max-w-2xl divide-y divide-border/75">
              {error && (
                <p role="alert" className="mb-4 rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
                  {error}
                </p>
              )}

              {/* 浅色 / 深色模式 */}
              <div className="grid gap-3 pb-6 sm:grid-cols-[1fr_auto] sm:items-center">
                <div>
                  <h3 className="text-sm font-medium">外观主题</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    选择浅色、深色或自动跟随系统外观。
                  </p>
                </div>
                <div className="inline-grid grid-cols-3 gap-1 rounded-xl bg-muted/85 p-1">
                  {themeOptions.map(({ value, label, Icon }) => {
                    const active = mode === value;
                    return (
                      <button
                        key={value}
                        type="button"
                        aria-pressed={active}
                        onClick={() => setMode(value)}
                        className={cn(
                          'inline-flex h-8.5 items-center justify-center gap-1.5 rounded-[8px] px-3 text-xs font-medium transition-all',
                          active
                            ? 'bg-background text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        <Icon size={14} />
                        <span>{label}</span>
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 聊天气泡与强调色 */}
              <div className="space-y-3 py-6">
                <div>
                  <h3 className="text-sm font-medium">聊天气泡与主题色</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    即时切换发送气泡与全站强调色。
                  </p>
                </div>
                <div className="flex flex-wrap gap-2.5">
                  {(Object.keys(ACCENT_PRESETS) as AccentId[]).map((key) => {
                    const item = ACCENT_PRESETS[key];
                    const active = prefs.accent === key;
                    return (
                      <button
                        key={key}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updateAppearance({ accent: key })}
                        className={cn(
                          'inline-flex items-center gap-2 rounded-xl border px-3 py-2 text-xs font-medium transition-all',
                          active
                            ? 'border-primary bg-accent text-accent-foreground shadow-2xs'
                            : 'border-border/80 bg-card hover:bg-muted/70',
                        )}
                      >
                        <span
                          className="size-3.5 rounded-full shadow-2xs"
                          style={{ backgroundColor: item.swatch }}
                        />
                        {item.label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 聊天字体大小 */}
              <div className="grid gap-3 py-6 sm:grid-cols-[1fr_auto] sm:items-center">
                <div>
                  <h3 className="text-sm font-medium">消息字体大小</h3>
                  <p className="mt-0.5 text-xs text-muted-foreground">
                    调整聊天气泡内的文字阅读字号。
                  </p>
                </div>
                <div className="inline-grid grid-cols-3 gap-1 rounded-xl bg-muted/85 p-1">
                  {(Object.keys(FONT_SIZE_PRESETS) as FontSizeId[]).map((sizeKey) => {
                    const active = prefs.fontSize === sizeKey;
                    return (
                      <button
                        key={sizeKey}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updateAppearance({ fontSize: sizeKey })}
                        className={cn(
                          'inline-flex h-8.5 items-center justify-center rounded-[8px] px-3.5 text-xs font-medium transition-all',
                          active
                            ? 'bg-background text-foreground shadow-xs'
                            : 'text-muted-foreground hover:text-foreground',
                        )}
                      >
                        {FONT_SIZE_PRESETS[sizeKey].label}
                      </button>
                    );
                  })}
                </div>
              </div>

              {/* 聊天背景壁纸 */}
              <div className="space-y-3 py-6">
                <div className="flex flex-wrap items-center justify-between gap-2">
                  <div>
                    <h3 className="text-sm font-medium">聊天背景壁纸</h3>
                    <p className="mt-0.5 text-xs text-muted-foreground">
                      选择预设渐变画布，或上传本地图片作为本机专属壁纸。
                    </p>
                  </div>
                  <div className="flex items-center gap-2">
                    <input
                      ref={wallpaperPicker}
                      type="file"
                      accept="image/png,image/jpeg,image/webp"
                      className="sr-only"
                      aria-label="上传自定义壁纸"
                      onChange={(e) => {
                        const f = e.target.files?.[0];
                        e.target.value = '';
                        if (f) void uploadWallpaper(f);
                      }}
                    />
                    <Button
                      type="button"
                      variant="outline"
                      className="h-8.5 min-h-0 rounded-xl px-3 text-xs"
                      onClick={() => wallpaperPicker.current?.click()}
                    >
                      <ImageIcon size={14} />
                      上传图片
                    </Button>
                  </div>
                </div>
                <div className="grid grid-cols-2 gap-3 sm:grid-cols-3">
                  {WALLPAPER_PRESETS.map((w) => {
                    const active = prefs.wallpaper === w.id;
                    return (
                      <button
                        key={w.id}
                        type="button"
                        aria-pressed={active}
                        onClick={() => updateAppearance({ wallpaper: w.id })}
                        className={cn(
                          'group overflow-hidden rounded-2xl border text-left transition-all',
                          active
                            ? 'border-primary ring-2 ring-primary/25'
                            : 'border-border/80 hover:border-primary/45',
                        )}
                      >
                        <div className="h-16 w-full" style={{ background: w.preview }} />
                        <div className="bg-card px-3 py-2 text-xs font-medium">{w.label}</div>
                      </button>
                    );
                  })}
                  {prefs.customWallpaper && (
                    <button
                      type="button"
                      aria-pressed={prefs.wallpaper === 'custom'}
                      onClick={() => updateAppearance({ wallpaper: 'custom' })}
                      className={cn(
                        'group overflow-hidden rounded-2xl border text-left transition-all',
                        prefs.wallpaper === 'custom'
                          ? 'border-primary ring-2 ring-primary/25'
                          : 'border-border/80 hover:border-primary/45',
                      )}
                    >
                      <div
                        className="h-16 w-full bg-cover bg-center"
                        style={{ backgroundImage: `url("${prefs.customWallpaper}")` }}
                      />
                      <div className="bg-card px-3 py-2 text-xs font-medium">自定义图片</div>
                    </button>
                  )}
                </div>
              </div>
            </div>
          )}

          {section === 'devices' && (
            <div className="max-w-3xl">
              {!devices && !error && (
                <div className="space-y-3">
                  <Skeleton className="h-16 rounded-xl" />
                  <Skeleton className="h-16 rounded-xl" />
                </div>
              )}
              {error && !action && (
                <p className="mb-3 rounded-xl bg-destructive/10 p-3 text-sm text-destructive" role="alert">
                  {error}
                </p>
              )}
              {devices?.length === 0 && (
                <p className="py-10 text-center text-sm text-muted-foreground">
                  没有已注册设备，请刷新页面。
                </p>
              )}
              {devices && devices.length > 0 && (
                <ul className="divide-y divide-border/75">
                  {devices.map((device) => {
                    const isCurrent = device.id === deviceId;
                    return (
                      <li key={device.id} className="flex items-center gap-3.5 py-4 first:pt-0">
                        <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-muted text-muted-foreground">
                          <Laptop size={17} />
                        </span>
                        <div className="min-w-0 flex-1 space-y-0.5">
                          {renamingId === device.id ? (
                            <form
                              className="flex flex-wrap items-center gap-1.5"
                              onSubmit={(e) => {
                                e.preventDefault();
                                void submitRename(device.id);
                              }}
                            >
                              <Input
                                aria-label="设备名称"
                                maxLength={64}
                                autoFocus
                                disabled={renameBusy}
                                value={renameDraft}
                                onChange={(e) => setRenameDraft(e.target.value)}
                                className="h-8 max-w-60 rounded-lg text-xs"
                              />
                              <Button
                                type="submit"
                                disabled={renameBusy || !renameDraft.trim()}
                                className="h-8 min-h-0 rounded-lg px-2.5 text-xs"
                              >
                                <Check size={13} />
                                保存
                              </Button>
                              <Button
                                type="button"
                                variant="ghost"
                                disabled={renameBusy}
                                className="size-8 min-h-0 min-w-0 rounded-lg p-0"
                                aria-label="取消重命名"
                                onClick={() => setRenamingId('')}
                              >
                                <X size={14} />
                              </Button>
                            </form>
                          ) : (
                            <div className="flex flex-wrap items-center gap-2">
                              <span className="text-sm font-medium">{device.name}</span>
                              {isCurrent && (
                                <span className="inline-flex items-center gap-1 text-xs text-success">
                                  <span className="size-1.5 rounded-full bg-success" />
                                  当前本机
                                </span>
                              )}
                            </div>
                          )}
                          <p className="text-xs text-muted-foreground">
                            创建于 {formatDateTime(device.createdAt)} · 公钥{' '}
                            <code className="font-mono text-[11.5px] text-foreground/80">
                              {device.identityKey.slice(0, 8)}…{device.identityKey.slice(-7, -1)}
                            </code>
                          </p>
                        </div>
                        <div className="flex shrink-0 items-center gap-0.5">
                          <Button
                            disabled={busy || renameBusy}
                            variant="ghost"
                            className="size-8.5 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:bg-muted hover:text-foreground"
                            aria-label={`重命名 ${device.name}`}
                            title="重命名设备"
                            onClick={() => {
                              setRenamingId(device.id);
                              setRenameDraft(device.name);
                            }}
                          >
                            <Pencil size={15} />
                          </Button>
                          <Button
                            disabled={busy}
                            variant="ghost"
                            className="size-8.5 min-h-0 min-w-0 shrink-0 rounded-full p-0 text-muted-foreground hover:bg-destructive/10 hover:text-destructive"
                            aria-label={`移除 ${device.name}`}
                            title={`移除 ${device.name}`}
                            onClick={() => {
                              setError('');
                              setAction(device);
                            }}
                          >
                            <Trash2 size={16} />
                          </Button>
                        </div>
                      </li>
                    );
                  })}
                </ul>
              )}
            </div>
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
          <SheetTitle>
            {logout
              ? '退出登录？'
              : revokeOthers
                ? '注销所有其他设备？'
                : local
                  ? '移除本机？'
                  : '移除设备？'}
          </SheetTitle>
          <SheetDescription className="text-pretty">
            {logout
              ? '清除本机密钥、消息和保留偏好后，将无法恢复历史消息。'
              : revokeOthers
                ? '除当前本机外，该账号的所有其他设备与登录会话都将立即失效并断开连接。'
                : local
                  ? '将清除本机数据和密钥，需重新注册设备才能继续使用。'
                  : `「${typeof action === 'object' ? action.name : ''}」将无法再以此设备身份接收新消息。`}
          </SheetDescription>
          {error && (
            <p role="alert" className="rounded-xl bg-destructive/10 p-3 text-sm text-destructive">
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
              {busy ? '处理中…' : logout ? '确认退出' : revokeOthers ? '确认注销' : '确认移除'}
            </Button>
          </div>
        </SheetContent>
      </Sheet>
      <Toast message={notice} onClose={() => setNotice('')} />
    </div>
  );
}

/**
 * 专属系统管理后台（仅管理员可见，从导航栏「系统」进入）。
 */
export function AdminConsolePage({
  session,
  onTitleChange,
  onPermissionsChange,
  onUserChange,
}: {
  session: Session;
  onTitleChange?: (title: string) => void;
  onPermissionsChange?: (perms: MemberPermissions) => void;
  onUserChange?: (user: PublicUser) => void;
}) {
  const { user } = session;
  const [section, setSection] = useState('overview');
  const [overviewReload, setOverviewReload] = useState(0);

  const adminSections = [
    { id: 'overview', label: '管理概览', Icon: LayoutDashboard },
    { id: 'users', label: '成员管理', Icon: Users },
    { id: 'groups', label: '群聊管理', Icon: MessagesSquare },
    { id: 'permissions', label: '权限管理', Icon: ShieldCheck },
    { id: 'invites', label: '注册与邀请', Icon: Ticket },
    { id: 'system', label: '系统设置', Icon: SlidersHorizontal },
    { id: 'files', label: '服务器文件', Icon: HardDrive },
    { id: 'about', label: '关于', Icon: Info },
  ];

  return (
    <div className="flex min-h-0 min-w-0 flex-1 flex-col bg-background md:flex-row">
      <aside className="shrink-0 border-b border-border/80 bg-surface md:w-[252px] md:border-r md:border-b-0">
        <div className="hidden items-center gap-3 px-4 pt-4 pb-3 md:flex md:px-5 md:pt-5">
          <span className="grid size-9 shrink-0 place-items-center rounded-xl bg-primary/12 text-primary">
            <SlidersHorizontal size={18} />
          </span>
          <div className="min-w-0">
            <h1 className="truncate text-[15px] font-semibold leading-tight">系统后台</h1>
            <p className="mt-0.5 text-xs text-muted-foreground">管理员控制台</p>
          </div>
        </div>
        <nav
          aria-label="系统管理分类"
          className="no-scrollbar flex gap-1 overflow-x-auto px-3 py-2 md:flex-col md:px-3 md:pt-0 md:pb-4"
        >
          {adminSections.map(({ id, label, Icon }) => (
            <SectionNavButton
              key={id}
              label={label}
              Icon={Icon}
              active={section === id}
              onClick={() => setSection(id)}
            />
          ))}
        </nav>
      </aside>

      <div key={section} className="min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        <div className="mx-auto grid max-w-5xl gap-5 p-4 pb-24 [overflow-wrap:anywhere] md:gap-6 md:px-10 md:py-8 md:pb-28">
          <header className="flex items-center justify-between gap-3 border-b border-border/75 pb-3.5 md:pb-4">
            <h2 className="text-[20px] font-semibold tracking-[-0.025em] md:text-[22px]">
              {adminSections.find(({ id }) => id === section)?.label}
            </h2>
            {section === 'overview' && (
              <Button
                variant="outline"
                className="h-8.5 min-h-0 shrink-0 rounded-xl px-3 text-xs"
                onClick={() => setOverviewReload((n) => n + 1)}
              >
                <RefreshCw size={13.5} />
                刷新
              </Button>
            )}
          </header>

          {section === 'overview' && (
            <AdminOverview
              reloadKey={overviewReload}
              onRefresh={() => setOverviewReload((n) => n + 1)}
              onShowFiles={() => setSection('files')}
            />
          )}
          {section === 'users' && (
            <AdminUsers
              selfId={user.id}
              onSelfUsernameChange={(nextUsername) =>
                onUserChange?.({ ...user, username: nextUsername })
              }
            />
          )}
          {section === 'groups' && <AdminGroups />}
          {section === 'permissions' && (
            <AdminPermissions onPermissionsChange={onPermissionsChange} />
          )}
          {section === 'invites' && <Invites />}
          {section === 'system' && <AdminSystemSettings onTitleChange={onTitleChange} />}
          {section === 'files' && <AdminFiles />}
          {section === 'about' && <AdminAbout />}
        </div>
      </div>
    </div>
  );
}
