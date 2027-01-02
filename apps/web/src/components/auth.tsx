import { useState, type FormEvent } from 'react';
import type { PublicUser, SetupStatus } from '@seplex/shared';
import { Eye, EyeOff, Moon, Sun } from 'lucide-react';
import { BrandLogo } from '@/components/ui/brand-logo';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { api } from '@/lib/device';
import { authHref, authPage, explain, type route } from '@/lib/account';
import { useTheme } from '@/lib/theme';

export function Brand({ title = 'Seplex' }: { title?: string }) {
  return (
    <div className="flex flex-col items-center gap-3.5 text-center">
      <BrandLogo size={76} className="drop-shadow-md" />
      <span className="max-w-full text-2xl font-bold tracking-tight [overflow-wrap:anywhere]">
        {title}
      </span>
    </div>
  );
}

export function Auth({
  location,
  status,
  onSuccess,
}: {
  location: ReturnType<typeof route>;
  status: SetupStatus;
  onSuccess: (user: PublicUser, title?: string) => void;
}) {
  const { resolved, toggle } = useTheme();
  const page = authPage(location.page, status.needsSetup);
  const register = page === 'register',
    setup = page === 'setup',
    login = !register && !setup;
  const [error, setError] = useState(''),
    [busy, setBusy] = useState(false),
    [visible, setVisible] = useState(false);

  async function submit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (busy) return;
    const data = new FormData(event.currentTarget);
    const credentials = {
      username: String(data.get('username')).trim(),
      password: String(data.get('password')),
    };
    const code = String(data.get('code') ?? '').trim();
    const title = String(data.get('title') ?? '').trim();
    if (setup && !title) return setError('请填写系统标题');
    setBusy(true);
    setError('');
    try {
      const { user } = setup
        ? await api.setupAdmin({ ...credentials, title })
        : register
          ? await api.register({ ...credentials, inviteCode: code || undefined })
          : await api.login(credentials);
      onSuccess(user, setup ? title : undefined);
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }

  return (
    <div className="chat-canvas relative flex min-h-dvh flex-1 flex-col items-center justify-center px-4 py-10 md:px-6">
      <button
        type="button"
        onClick={toggle}
        aria-label={resolved === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
        title={resolved === 'dark' ? '切换到浅色模式' : '切换到深色模式'}
        className="tg-glass fixed top-4 right-4 grid size-10 place-items-center rounded-full border border-border/70 text-foreground shadow-sm transition-transform hover:scale-105"
      >
        {resolved === 'dark' ? <Sun size={18} /> : <Moon size={18} />}
      </button>

      <main className="tg-animate-pop w-full min-w-0 max-w-[26rem]">
        <div className="mb-6 flex justify-center">
          <Brand title={status.title} />
        </div>
        <Card className="tg-dialog-shadow rounded-[26px] border-border/65 bg-card/96 p-6 backdrop-blur-md sm:p-8">
          <div className="space-y-1.5 text-center">
            <h1 className="text-[22px] font-semibold tracking-[-0.025em]">
              {setup
                ? '初始化管理员'
                : register
                  ? status.publicRegistration
                    ? '创建新账号'
                    : '邀请注册'
                  : '登录账号'}
            </h1>
            <p className="text-sm text-muted-foreground">
              {setup
                ? '创建首个管理员账号，完成后可在后台配置系统参数。'
                : register
                  ? '填写用户名和密码完成账号注册。'
                  : '欢迎回来，请输入你的用户名和密码登录。'}
            </p>
          </div>
          {!setup && location.join && (
            <p
              role="status"
              className="mt-4 rounded-xl border border-primary/20 bg-primary/8 px-3.5 py-2.5 text-xs leading-relaxed text-foreground/90"
            >
              {register
                ? status.publicRegistration
                  ? '完成注册后将自动加入受邀群聊。'
                  : '完成注册后将自动加入受邀群聊；下方请填写管理员提供的站点注册邀请码（非群邀请码）。'
                : '登录后将自动加入受邀群聊。'}
            </p>
          )}
          <form onSubmit={submit} className="mt-6 grid min-w-0 gap-4">
            {setup && (
              <div className="space-y-1.5">
                <Label htmlFor="title">系统标题</Label>
                <Input
                  id="title"
                  name="title"
                  required
                  maxLength={64}
                  defaultValue={status.title}
                />
              </div>
            )}
            {register && (
              <div className="space-y-1.5">
                <Label htmlFor="code">
                  {status.publicRegistration ? '邀请码（选填）' : '邀请码'}
                </Label>
                <Input
                  required={!status.publicRegistration}
                  id="code"
                  name="code"
                  type="text"
                  autoComplete="off"
                  autoCapitalize="none"
                  defaultValue={location.invite}
                  maxLength={128}
                  placeholder="粘贴管理员提供的邀请码"
                />
              </div>
            )}
            <div className="space-y-1.5">
              <Label htmlFor="username">用户名</Label>
              <Input
                required
                id="username"
                name="username"
                autoComplete="username"
                autoCapitalize="none"
                spellCheck={false}
                pattern="[A-Za-z0-9_]{3,32}"
                title="3–32 位英文字母、数字或下划线"
                placeholder={login ? '输入用户名' : '3–32 位字母、数字或下划线'}
              />
            </div>
            <div className="space-y-1.5">
              <Label htmlFor="password">密码</Label>
              <div className="relative">
                <Input
                  required
                  id="password"
                  name="password"
                  type={visible ? 'text' : 'password'}
                  className="pr-11"
                  autoComplete={login ? 'current-password' : 'new-password'}
                  placeholder="输入密码"
                />
                <Button
                  type="button"
                  variant="ghost"
                  className="absolute top-0.5 right-0.5 size-10 min-h-0 min-w-0 rounded-xl p-0 text-muted-foreground"
                  aria-label={visible ? '隐藏密码' : '显示密码'}
                  onClick={() => setVisible(!visible)}
                >
                  {visible ? <EyeOff size={18} /> : <Eye size={18} />}
                </Button>
              </div>
            </div>
            {error && (
              <p
                role="alert"
                className="rounded-xl bg-destructive/10 px-3 py-2 text-sm text-destructive"
              >
                {error}
              </p>
            )}
            <Button disabled={busy} className="mt-1 h-11 rounded-xl text-[15px] font-medium">
              {busy ? '正在提交…' : setup ? '创建管理员' : register ? '注册并登录' : '登录'}
            </Button>
          </form>
          {!setup && (
            <div className="mt-4 border-t border-border/60 pt-4 text-center text-sm text-muted-foreground">
              {login ? (
                <>
                  还没有账号？
                  <a
                    href={authHref('register', location)}
                    className="ml-1 font-medium text-primary hover:underline"
                  >
                    {status.publicRegistration ? '注册账号' : '邀请注册'}
                  </a>
                </>
              ) : (
                <>
                  已有账号？
                  <a
                    href={authHref('login', location)}
                    className="ml-1 font-medium text-primary hover:underline"
                  >
                    返回登录
                  </a>
                </>
              )}
            </div>
          )}
        </Card>
      </main>
    </div>
  );
}
