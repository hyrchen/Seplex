import { useState, type FormEvent } from 'react';
import type { PublicUser, SetupStatus } from '@sepril/shared';
import { Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { api } from '@/lib/device';
import { authPage, explain, type route } from '@/lib/account';

export function Brand({ title = 'Sepril' }: { title?: string }) {
  return (
    <div className="flex items-center gap-2.5 text-2xl font-semibold">
      <span className="grid size-11 shrink-0 place-items-center rounded-[14px] bg-primary text-primary-foreground">
        <ShieldCheck size={25} aria-hidden />
      </span>
      <span className="min-w-0 [overflow-wrap:anywhere]">{title}</span>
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
        ? await api.setupAdmin({ ...credentials, token: code, title })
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
    <main className="m-auto w-full min-w-0 max-w-[28rem] px-4 py-10 md:px-6">
      <div className="mb-8 flex justify-center">
        <Brand title={status.title} />
      </div>
      <Card className="bg-card p-6 shadow-none sm:p-9">
        <h1 className="text-2xl font-semibold">
          {setup
            ? '初始化管理员'
            : register
              ? status.publicRegistration
                ? '创建账号'
                : '邀请注册'
              : '登录'}
        </h1>
        {setup && <p className="mt-2 text-sm text-muted-foreground">从容器日志复制初始化凭证。</p>}
        <form
          onSubmit={submit}
          className={setup ? 'mt-6 grid min-w-0 gap-5' : 'mt-5 grid min-w-0 gap-5'}
        >
          {setup && (
            <div className="space-y-2">
              <Label htmlFor="title">系统标题</Label>
              <Input id="title" name="title" required maxLength={64} defaultValue={status.title} />
            </div>
          )}
          {!login && (
            <div className="space-y-2">
              <Label htmlFor="code">
                {setup ? '初始化凭证' : status.publicRegistration ? '邀请码（选填）' : '邀请码'}
              </Label>
              <Input
                required={setup || !status.publicRegistration}
                id="code"
                name="code"
                type={setup ? 'password' : 'text'}
                autoComplete="off"
                autoCapitalize="none"
                defaultValue={register ? location.invite : ''}
                maxLength={setup ? undefined : 128}
              />
            </div>
          )}
          <div className="space-y-2">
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
          <div className="space-y-2">
            <Label htmlFor="password">密码</Label>
            <div className="relative">
              <Input
                required
                id="password"
                name="password"
                minLength={10}
                maxLength={128}
                type={visible ? 'text' : 'password'}
                className="pr-12"
                autoComplete={login ? 'current-password' : 'new-password'}
                placeholder={login ? '输入密码' : '10–128 个字符'}
              />
              <Button
                type="button"
                variant="ghost"
                className="absolute right-0.5 top-0.5 px-0 text-muted-foreground"
                aria-label={visible ? '隐藏密码' : '显示密码'}
                onClick={() => setVisible(!visible)}
              >
                {visible ? <EyeOff /> : <Eye />}
              </Button>
            </div>
          </div>
          {error && (
            <p role="alert" className="text-sm text-destructive">
              {error}
            </p>
          )}
          <Button disabled={busy} className="mt-1 h-12 text-base font-medium">
            {busy ? '正在提交…' : setup ? '创建管理员' : register ? '注册并登录' : '登录'}
          </Button>
        </form>
        <div className="mt-3 flex flex-wrap justify-between">
          {login ? (
            <Button variant="link" className="px-0" asChild>
              <a href="#/register">{status.publicRegistration ? '注册账号' : '邀请注册'}</a>
            </Button>
          ) : (
            !setup && (
              <Button variant="link" className="px-0" asChild>
                <a href="#/login">返回登录</a>
              </Button>
            )
          )}
        </div>
      </Card>
      <p className="mt-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <ShieldCheck size={17} />
        端到端加密，密钥仅保存在本机
      </p>
    </main>
  );
}
