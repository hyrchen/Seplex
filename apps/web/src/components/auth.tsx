import { useState, type FormEvent } from 'react';
import type { PublicUser } from '@sepril/shared';
import { ArrowRight, Eye, EyeOff, ShieldCheck } from 'lucide-react';
import { Button } from '@/components/ui/button';
import { Input } from '@/components/ui/input';
import { Label } from '@/components/ui/label';
import { Card } from '@/components/ui/card';
import { api } from '@/lib/device';
import { explain, type route } from '@/lib/account';

export function Brand() {
  return (
    <div className="flex items-center gap-2.5 text-2xl font-semibold tracking-tight">
      <img src="/icon-192.png" width="40" height="40" className="rounded-xl" alt="" />
      Sepril
    </div>
  );
}
export function Auth({
  location,
  onSuccess,
}: {
  location: ReturnType<typeof route>;
  onSuccess: (user: PublicUser) => void;
}) {
  const register = location.page === 'register',
    setup = location.page === 'setup',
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
    setBusy(true);
    setError('');
    try {
      const { user } = setup
        ? await api.setupAdmin({ ...credentials, token: code })
        : register
          ? await api.register({ ...credentials, inviteCode: code })
          : await api.login(credentials);
      onSuccess(user);
    } catch (e) {
      setError(explain(e));
      setBusy(false);
    }
  }
  return (
    <main className="m-auto min-w-0 w-full max-w-[30rem] px-4 py-8 md:px-6">
      <div className="mb-7 flex justify-center">
        <Brand />
      </div>
      <Card className="p-6 sm:p-9 shadow-[0_12px_42px_-24px_#164c4940]">
        <h1 className="text-2xl font-semibold">
          {setup ? '初始化管理员' : register ? '邀请注册' : '登录'}
        </h1>
        <p className="mt-2 text-sm text-muted-foreground">
          {setup
            ? '首次部署时，请从容器日志复制 Setup token。'
            : register
              ? '使用管理员发放的一次性邀请码创建账号。'
              : '使用你的私域账号登录 Sepril。'}
        </p>
        <form onSubmit={submit} className="mt-6 grid min-w-0 gap-5">
          {!login && (
            <div className="space-y-2">
              <Label htmlFor="code">{setup ? '初始化凭证' : '邀请码'}</Label>
              <Input
                required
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
          <Button disabled={busy} className="mt-1 h-12 text-base">
            {busy ? '正在提交…' : setup ? '创建管理员' : register ? '注册并登录' : '登录'}
            <ArrowRight />
          </Button>
        </form>
        <div className="mt-3 flex flex-wrap justify-between">
          {login ? (
            <>
              <Button variant="link" className="px-0" asChild>
                <a href="#/register">邀请注册</a>
              </Button>
              <Button variant="link" className="px-0 text-muted-foreground" asChild>
                <a href="#/setup">初始化管理员</a>
              </Button>
            </>
          ) : (
            <Button variant="link" className="px-0" asChild>
              <a href="#/login">返回登录</a>
            </Button>
          )}
        </div>
      </Card>
      <p className="mt-6 flex items-center justify-center gap-2 text-sm text-muted-foreground">
        <ShieldCheck size={17} />
        端到端加密 · 密钥仅保存在本机
      </p>
    </main>
  );
}
