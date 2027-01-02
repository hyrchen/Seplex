import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { MemberPermissions, PublicUser } from '@seplex/shared';
import { Keyboard, MessagesSquare, Moon, SlidersHorizontal, Sun } from 'lucide-react';
import { ApiError } from '@/core/api';
import { api, prepare, type Session, signOut } from '@/lib/device';
import { route, postAuthChatPath, explain, userDisplayName } from '@/lib/account';
import { initTheme, useTheme } from '@/lib/theme';
import { applyAppearance, readAppearance } from '@/lib/chat-prefs';
import { registerServiceWorker } from '@/lib/push';
import { cn } from '@/lib/utils';
import { Auth } from '@/components/auth';
import { AdminConsolePage, UserProfilePage } from '@/components/settings';
import { ShortcutsModal } from '@/components/shortcuts-modal';
import { ChatPage } from '@/features/chat';
import { BrandLogo } from '@/components/ui/brand-logo';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EntityAvatar } from '@/components/ui/entity-avatar';
import './index.css';

initTheme();
applyAppearance(readAppearance());
void registerServiceWorker();

type ActiveView = 'chat' | 'profile' | 'admin';

function Shell({
  session,
  title,
  view,
  permissions,
  targetRoom,
  targetMessageId,
  joinGroupCode,
  onJoinHandled,
  onReset,
  onTitleChange,
  onPermissionsChange,
  onUserChange,
  onUnreadTotalChange,
}: {
  title: string;
  session: Session;
  view: ActiveView;
  permissions: MemberPermissions;
  targetRoom: string;
  targetMessageId: string;
  joinGroupCode: string;
  onJoinHandled: () => void;
  onReset: (logout: boolean) => void;
  onTitleChange: (title: string) => void;
  onPermissionsChange: (perms: MemberPermissions) => void;
  onUserChange: (user: PublicUser) => void;
  onUnreadTotalChange: (count: number) => void;
}) {
  const { resolved, toggle } = useTheme();
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const isAdmin = session.user.role === 'admin';
  const effectiveView: ActiveView = view === 'admin' && !isAdmin ? 'chat' : view;
  const selfName = userDisplayName(session.user);

  // 全局快捷键 Ctrl/Cmd + / 打开或关闭快捷键速查表
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => {
      if ((e.ctrlKey || e.metaKey) && e.key === '/') {
        e.preventDefault();
        setShortcutsOpen((v) => !v);
      }
    };
    window.addEventListener('keydown', onKey);
    return () => window.removeEventListener('keydown', onKey);
  }, []);

  const navItems = [
    { label: '聊天', href: '#/chat', Icon: MessagesSquare, active: effectiveView === 'chat' },
    ...(isAdmin
      ? [{ label: '系统', href: '#/admin', Icon: SlidersHorizontal, active: effectiveView === 'admin' }]
      : []),
  ];

  return (
    <div className="app-shell flex min-w-0 flex-1 flex-col-reverse bg-surface md:flex-row">
      <nav
        aria-label="主导航"
        className="tg-glass z-20 flex shrink-0 items-center justify-around gap-2 border-t border-border/80 px-3 py-1.5 md:w-[68px] md:flex-col md:justify-start md:border-t-0 md:border-r md:bg-rail md:px-2 md:py-3.5 md:backdrop-blur-none"
      >
        <a
          href="#/chat"
          title={title}
          aria-label={title}
          className="mb-3 hidden place-items-center transition-transform hover:scale-[1.04] md:grid"
        >
          <BrandLogo size={42} className="drop-shadow-xs" />
        </a>
        {navItems.map(({ label, href, Icon, active }) => (
          <a
            key={href}
            href={href}
            title={label}
            aria-current={active ? 'page' : undefined}
            className={cn(
              'relative flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1.5 text-[11px] font-medium transition-colors md:size-11 md:flex-none md:gap-1 md:py-0',
              active
                ? 'bg-[var(--chat-active)] text-primary md:before:absolute md:before:-left-2.5 md:before:top-2.5 md:before:bottom-2.5 md:before:w-[3px] md:before:rounded-r-full md:before:bg-primary'
                : 'text-muted-foreground hover:bg-[var(--chat-hover)] hover:text-foreground',
            )}
          >
            <Icon size={21} strokeWidth={active ? 2.2 : 1.9} />
            <span className="leading-none md:text-[10px]">{label}</span>
          </a>
        ))}

        {/* 移动端底部导航中的个人头像入口（点击进入用户设置） */}
        <a
          href="#/profile"
          title={`${selfName}（用户设置）`}
          aria-label={`${selfName} 的用户设置`}
          aria-current={effectiveView === 'profile' ? 'page' : undefined}
          className={cn(
            'flex flex-1 flex-col items-center justify-center gap-0.5 rounded-xl py-1 text-[11px] font-medium transition-colors md:hidden',
            effectiveView === 'profile'
              ? 'bg-[var(--chat-active)] text-primary'
              : 'text-muted-foreground hover:bg-[var(--chat-hover)] hover:text-foreground',
          )}
        >
          <EntityAvatar
            seed={session.user.id}
            name={selfName}
            avatarId={session.user.avatarId}
            size="xs"
            className={effectiveView === 'profile' ? 'ring-2 ring-primary/50' : undefined}
          />
          <span className="leading-none">我</span>
        </a>

        {/* 桌面端左侧栏底部：快捷键速查 + 深浅色切换 + 个人头像（点击进入用户设置） */}
        <div className="hidden md:mt-auto md:flex md:flex-col md:items-center md:gap-2.5">
          <button
            type="button"
            onClick={() => setShortcutsOpen(true)}
            title="快捷键速查表 (Ctrl+/)"
            aria-label="快捷键速查表"
            className="grid size-10 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            <Keyboard size={18} />
          </button>
          <button
            type="button"
            onClick={toggle}
            title={resolved === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            aria-label={resolved === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
            className="grid size-10 place-items-center rounded-full text-muted-foreground transition-colors hover:bg-muted hover:text-foreground"
          >
            {resolved === 'dark' ? <Sun size={19} /> : <Moon size={19} />}
          </button>
          <a
            href="#/profile"
            title={`${selfName}（用户设置）`}
            aria-label={`${selfName} 的用户设置`}
            aria-current={effectiveView === 'profile' ? 'page' : undefined}
            className={cn(
              // 使用 block 容器，避免 inline 元素行盒基线留白把圆形 ring 撑成椭圆
              'block rounded-full ring-2 transition-all',
              effectiveView === 'profile'
                ? 'ring-primary'
                : 'ring-transparent hover:ring-primary/40',
            )}
          >
            <EntityAvatar
              seed={session.user.id}
              name={selfName}
              avatarId={session.user.avatarId}
              size="sm"
            />
          </a>
        </div>
      </nav>
      <main className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {effectiveView === 'profile' ? (
          <UserProfilePage
            session={session}
            onReset={onReset}
            onUserChange={onUserChange}
          />
        ) : effectiveView === 'admin' ? (
          <AdminConsolePage
            session={session}
            onTitleChange={onTitleChange}
            onPermissionsChange={onPermissionsChange}
            onUserChange={onUserChange}
          />
        ) : (
          <ChatPage
            session={session}
            title={title}
            permissions={permissions}
            targetRoom={targetRoom}
            targetMessageId={targetMessageId}
            joinGroupCode={joinGroupCode}
            onJoinHandled={onJoinHandled}
            onPermissionsChange={onPermissionsChange}
            onSelfChange={onUserChange}
            onUnreadTotalChange={onUnreadTotalChange}
          />
        )}
      </main>
      {shortcutsOpen && <ShortcutsModal onClose={() => setShortcutsOpen(false)} />}
    </div>
  );
}

const readRoute = () => route(location.hash, location.search);

function App() {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.setupStatus>>>();
  const [unreadTotal, setUnreadTotal] = useState(0);
  useEffect(() => {
    const base = status?.title ?? 'Seplex';
    document.title = unreadTotal > 0 ? `(${unreadTotal}) ${base}` : base;
  }, [status?.title, unreadTotal]);
  const [page, setPage] = useState(readRoute),
    [guest, setGuest] = useState(false),
    [session, setSession] = useState<Session>();
  const [message, setMessage] = useState('正在检查登录状态…'),
    [error, setError] = useState('');
  const [removed, setRemoved] = useState(false);
  const [retry, setRetry] = useState<() => void>();

  function navigate(path: string) {
    history.replaceState(null, '', location.pathname + '#/' + path);
    setPage(readRoute());
  }
  function login() {
    api.deviceId = undefined;
    navigate('login');
    void start();
  }
  async function connect(user: PublicUser) {
    setRemoved(false);
    setGuest(false);
    setError('');
    setMessage('正在准备本机环境…');
    const cur = readRoute();
    if (cur.join) navigate(postAuthChatPath(cur));
    else if (cur.page !== 'profile' && cur.page !== 'admin' && cur.page !== 'chat')
      navigate('chat');
    try {
      setSession(await prepare(user));
    } catch (e) {
      setError(explain(e));
      setRetry(() => () => location.reload());
    }
  }
  async function start() {
    setError('');
    setMessage('正在检查登录状态…');
    try {
      const current = await api.setupStatus();
      setStatus(current);
      if (current.needsSetup) {
        navigate('setup');
        setGuest(true);
        return;
      }
      const { user } = await api.me();
      await connect(user);
    } catch (e) {
      if (e instanceof ApiError && e.status === 401) {
        setGuest(true);
        return;
      }
      setError(explain(e));
      setRetry(() => start);
    }
  }
  useEffect(() => {
    const change = () => setPage(readRoute());
    window.addEventListener('hashchange', change);
    void start();
    return () => window.removeEventListener('hashchange', change);
  }, []);

  async function reset(current: Session, logout: boolean) {
    setSession(undefined);
    setError('');
    setMessage('正在清除本机数据…');
    api.deviceId = undefined;
    try {
      await current.storage.clearAll();
      current.storage.close();
    } catch (e) {
      setError('本机数据未清除：' + explain(e));
      setRetry(() => () => void reset(current, logout));
      return;
    }
    if (logout) login();
    else {
      setRemoved(true);
      setMessage('本机已移除');
      setError('重新注册设备后可继续使用。');
      setRetry(() => () => void connect(current.user));
    }
  }

  const permissions: MemberPermissions = {
    allowMemberPrivateChat: status?.allowMemberPrivateChat ?? true,
    allowMemberAdminChat: status?.allowMemberAdminChat ?? true,
    allowGroupCreate: status?.allowGroupCreate ?? true,
  };

  if (guest && status)
    return (
      <Auth
        key={page.page + page.invite}
        location={page}
        status={status}
        onSuccess={(user, title) => {
          if (title) setStatus({ ...status, title, needsSetup: false });
          void connect(user);
        }}
      />
    );
  if (session) {
    const view: ActiveView =
      page.page === 'profile' ? 'profile' : page.page === 'admin' ? 'admin' : 'chat';
    return (
      <Shell
        title={status?.title ?? 'Seplex'}
        session={session}
        view={view}
        permissions={permissions}
        targetRoom={page.room}
        targetMessageId={page.msg}
        joinGroupCode={page.join}
        onJoinHandled={() => navigate('chat')}
        onReset={(logout) => void reset(session, logout)}
        onTitleChange={(title) =>
          setStatus((current) => (current ? { ...current, title } : current))
        }
        onPermissionsChange={(next) =>
          setStatus((current) => (current ? { ...current, ...next } : current))
        }
        onUserChange={(nextUser) =>
          setSession((current) => (current ? { ...current, user: nextUser } : current))
        }
        onUnreadTotalChange={setUnreadTotal}
      />
    );
  }
  return (
    <div className="chat-canvas flex flex-1 items-center justify-center p-4">
      <Card className="tg-animate-pop tg-dialog-shadow w-full max-w-sm space-y-5 rounded-[26px] border-border/60 p-8 text-center">
        <BrandLogo size={64} className="mx-auto drop-shadow-md" />
        <div className="space-y-1.5">
          <p role="status" className="text-base font-semibold">
            {error && !removed ? '暂时无法继续' : message}
          </p>
        </div>
        {error && (
          <>
            <p role="alert" className="rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive">
              {error}
            </p>
            <div className="flex flex-wrap justify-center gap-2">
              <Button onClick={retry}>{removed ? '重新注册设备' : '重试'}</Button>
              {removed && (
                <Button
                  variant="outline"
                  onClick={() =>
                    void signOut()
                      .then(login)
                      .catch((e) => setError(explain(e)))
                  }
                >
                  退出登录
                </Button>
              )}
            </div>
          </>
        )}
      </Card>
    </div>
  );
}

createRoot(document.getElementById('root')!).render(<App />);
