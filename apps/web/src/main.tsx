import { useState, useEffect } from 'react';
import { createRoot } from 'react-dom/client';
import type { PublicUser } from '@sepril/shared';
import { MessagesSquare, Settings as Gear, ShieldCheck } from 'lucide-react';
import { ApiError } from '@/core/api';
import { api, prepare, type Session, signOut } from '@/lib/device';
import { route, explain } from '@/lib/account';
import { cn } from '@/lib/utils';
import { Auth, Brand } from '@/components/auth';
import { Settings } from '@/components/settings';
import { Button } from '@/components/ui/button';
import { Card } from '@/components/ui/card';
import './index.css';

function Shell({
  session,
  settings,
  onReset,
}: {
  session: Session;
  settings: boolean;
  onReset: (logout: boolean) => void;
}) {
  return (
    <div className="app-shell flex min-w-0 flex-1 flex-col-reverse md:flex-row">
      <nav
        aria-label="主导航"
        className="flex shrink-0 gap-2 border-t bg-card px-4 py-2 md:w-56 md:flex-col md:border-t-0 md:border-r md:p-5 lg:w-64"
      >
        <div className="hidden px-2 py-4 mb-5 md:block">
          <Brand />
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
              'flex-1 flex-col gap-1 py-1 text-xs text-muted-foreground md:flex-none md:flex-row md:justify-start md:gap-3 md:text-base',
              active && 'bg-accent text-primary hover:bg-accent',
            )}
          >
            <a href={href} aria-current={active ? 'page' : undefined}>
              <Icon />
              {label}
            </a>
          </Button>
        ))}
      </nav>
      <main className="flex min-h-0 min-w-0 flex-1 overflow-y-auto overscroll-contain">
        {settings ? (
          <Settings session={session} onReset={onReset} />
        ) : (
          <div className="m-auto p-6 text-center">
            <MessagesSquare size={48} className="mx-auto mb-5 text-primary" />
            <h1 className="text-2xl font-semibold">聊天</h1>
            <p className="mt-2 text-muted-foreground">群聊/私聊界面即将上线</p>
          </div>
        )}
      </main>
    </div>
  );
}
const readRoute = () => route(location.hash, location.search);
function App() {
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
    setGuest(true);
    setError('');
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
    try {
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
  if (guest) return <Auth key={page.page + page.invite} location={page} onSuccess={connect} />;
  if (session)
    return (
      <Shell
        session={session}
        settings={page.page === 'settings'}
        onReset={(logout) => void reset(session, logout)}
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
