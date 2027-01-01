import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { PublicUser } from '@seplex/shared';
import { MessagesSquare, Settings as Gear, ShieldCheck } from 'lucide-react';
import { ApiError } from '@/core/api';
import { api, prepare, type Session, signOut } from '@/lib/device';
import { route, explain } from '@/lib/account';
import { cn } from '@/lib/utils';
import { Auth } from '@/components/auth';
import { Settings } from '@/components/settings';
import { ChatPage } from '@/features/chat';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import './index.css';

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
  return (
    <div className="app-shell flex min-w-0 flex-1 flex-col-reverse md:flex-row">
      <nav
        aria-label="主导航"
        className="flex shrink-0 items-center gap-2 border-t border-border/70 bg-card px-4 py-1.5 md:w-16 md:flex-col md:border-t-0 md:border-r md:px-2 md:py-4"
      >
        <div
          title={title}
          className="mb-5 hidden size-10 place-items-center rounded-[14px] bg-primary text-primary-foreground md:grid"
        >
          <ShieldCheck size={25} aria-label={title} />
        </div>
        {[
          { label: '聊天', href: '#/chat', Icon: MessagesSquare, active: !settings },
          { label: '设置', href: '#/settings', Icon: Gear, active: settings },
        ].map(({ label, href, Icon, active }) => (
          <Button
            key={href}
            asChild
            variant="ghost"
            className={cn(
              'relative flex-1 flex-col gap-1 py-1 text-xs text-muted-foreground md:size-11 md:flex-none md:p-0 md:[&_svg]:size-[21px]',
              href === '#/settings' && 'md:mt-auto',
              active &&
                'bg-accent text-primary hover:bg-accent md:bg-transparent md:before:absolute md:before:-left-2 md:before:top-2.5 md:before:bottom-2.5 md:before:w-[3px] md:before:rounded-r-full md:before:bg-primary md:hover:bg-muted/70',
            )}
          >
            <a href={href} title={label} aria-current={active ? 'page' : undefined}>
              <Icon />
              <span className="md:sr-only">{label}</span>
            </a>
          </Button>
        ))}
        <a
          href="#/settings"
          title={session.user.username}
          aria-label={`${session.user.username} 的账户设置`}
          className="hidden size-9 place-items-center rounded-full bg-muted text-sm font-medium text-foreground transition-colors hover:bg-accent hover:text-primary md:grid"
        >
          {Array.from(session.user.username)[0]?.toUpperCase()}
        </a>
      </nav>
      <main className="flex min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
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
    setMessage('正在准备本机加密密钥…');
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
    <Card className="m-auto w-full max-w-sm space-y-4 p-7 text-center">
      <ShieldCheck size={38} className="mx-auto text-primary" />
      <p role="status">{error && !removed ? '暂时无法继续' : message}</p>
      {error && (
        <>
          <p role="alert" className="text-sm text-muted-foreground">
            {error}
          </p>
          <Button onClick={retry}>{removed ? '重新注册设备' : '重试'}</Button>
          {removed && (
            <Button
              className="ml-2"
              variant="ghost"
              onClick={() =>
                void signOut()
                  .then(login)
                  .catch((e) => setError(explain(e)))
              }
            >
              退出登录
            </Button>
          )}
        </>
      )}
    </Card>
  );
}
createRoot(document.getElementById('root')!).render(<App />);
