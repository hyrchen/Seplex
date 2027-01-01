import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { PublicUser } from '@seplex/shared';
import { MessagesSquare, Moon, Settings as Gear, Sun } from 'lucide-react';
import { ApiError } from '@/core/api';
import { api, prepare, type Session, signOut } from '@/lib/device';
import { route, explain } from '@/lib/account';
import { initTheme, useTheme } from '@/lib/theme';
import { cn } from '@/lib/utils';
import { Auth } from '@/components/auth';
import { Settings } from '@/components/settings';
import { ChatPage } from '@/features/chat';
import { BrandLogo } from '@/components/ui/brand-logo';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import { EntityAvatar } from '@/components/ui/entity-avatar';
import './index.css';

initTheme();

function Shell({
  session,
  title,
  settings,
  onReset,
  onTitleChange,
}: {
  title: string;
  session: Session;
  settings: boolean;
  onReset: (logout: boolean) => void;
  onTitleChange: (title: string) => void;
}) {
  const { resolved, toggle } = useTheme();
  const navItems = [
    { label: '聊天', href: '#/chat', Icon: MessagesSquare, active: !settings },
    { label: '设置', href: '#/settings', Icon: Gear, active: settings },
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
        <div className="hidden md:mt-auto md:flex md:flex-col md:items-center md:gap-2.5">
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
            href="#/settings"
            title={`${session.user.username}（账户设置）`}
            aria-label={`${session.user.username} 的账户设置`}
            className="rounded-full ring-2 ring-transparent transition-all hover:ring-primary/40"
          >
            <EntityAvatar seed={session.user.id} name={session.user.username} size="sm" />
          </a>
        </div>
      </nav>
      <main className="flex min-h-0 min-w-0 flex-1 overflow-hidden">
        {settings ? (
          <Settings session={session} onReset={onReset} onTitleChange={onTitleChange} />
        ) : (
          <ChatPage session={session} title={title} />
        )}
      </main>
    </div>
  );
}

const readRoute = () => route(location.hash, location.search);

function App() {
  const [status, setStatus] = useState<Awaited<ReturnType<typeof api.setupStatus>>>();
  useEffect(() => {
    document.title = status?.title ?? 'Seplex';
  }, [status?.title]);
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
    if (readRoute().page !== 'settings') navigate('chat');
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
  if (session)
    return (
      <Shell
        title={status?.title ?? 'Seplex'}
        session={session}
        settings={page.page === 'settings'}
        onReset={(logout) => void reset(session, logout)}
        onTitleChange={(title) =>
          setStatus((current) => (current ? { ...current, title } : current))
        }
      />
    );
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
