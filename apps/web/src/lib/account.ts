import { RETENTION_PRESET_SECONDS, type RetentionPolicy } from '@seplex/shared';
import { ApiError } from '@/core/api';

export function route(hash: string, search: string) {
  const [path, query] = hash.split('?');
  const hashParams = new URLSearchParams(query);
  const searchParams = new URLSearchParams(search);
  const invite = hashParams.get('invite') ?? searchParams.get('invite') ?? '';
  const join = hashParams.get('join') ?? searchParams.get('join') ?? '';
  const room = hashParams.get('room') ?? '';
  const msg = hashParams.get('msg') ?? '';
  const page =
    path === '#/profile' || path === '#/settings'
      ? 'profile'
      : path === '#/admin'
        ? 'admin'
        : path === '#/chat'
          ? 'chat'
          : path === '#/setup'
            ? 'setup'
            : path === '#/register' || (!path && invite)
              ? 'register'
              : 'login';
  return { page, invite, join, room, msg } as const;
}
export function authHref(
  target: 'login' | 'register',
  current: Pick<ReturnType<typeof route>, 'invite' | 'join'>,
) {
  const params = new URLSearchParams();
  if (current.invite) params.set('invite', current.invite);
  if (current.join) params.set('join', current.join);
  const query = params.toString();
  return `#/${target}${query ? `?${query}` : ''}`;
}
export function postAuthChatPath(current: Pick<ReturnType<typeof route>, 'join'>) {
  return current.join ? `chat?join=${encodeURIComponent(current.join)}` : 'chat';
}
export function authPage(page: ReturnType<typeof route>['page'], needsSetup: boolean) {
  if (needsSetup) return 'setup';
  return page === 'register' ? 'register' : 'login';
}
export function deviceName(ua: string) {
  const browser = /Edg/.test(ua)
    ? 'Edge'
    : /Firefox|FxiOS/.test(ua)
      ? 'Firefox'
      : /Chrome|CriOS/.test(ua)
        ? 'Chrome'
        : /Safari/.test(ua)
          ? 'Safari'
          : '浏览器';
  const os = /Android/.test(ua)
    ? 'Android'
    : /iPhone|iPad/.test(ua)
      ? 'iOS'
      : /Windows/.test(ua)
        ? 'Windows'
        : /Mac/.test(ua)
          ? 'macOS'
          : /Linux/.test(ua)
            ? 'Linux'
            : '本机';
  return `${browser} · ${os}`;
}
export const retentionOptions = [0, ...RETENTION_PRESET_SECONDS].map((seconds) => ({
  seconds,
  label: !seconds
    ? '永久保留'
    : seconds >= 86400
      ? `${seconds / 86400} 天`
      : seconds >= 3600
        ? `${seconds / 3600} 小时`
        : `${seconds / 60} 分钟`,
}));
export function policyFromValue(value: string): RetentionPolicy {
  const option = retentionOptions.find((item) => String(item.seconds) === value);
  if (!option) throw new RangeError('保留时间无效');
  return option.seconds ? { mode: 'duration', seconds: option.seconds } : { mode: 'forever' };
}
const reasons: Record<string, string> = {
  INVALID_CREDENTIALS: '用户名或密码错误',
  INVITE_INVALID: '请填写有效的邀请码，确认未过期、未吊销且仍有剩余次数',
  USERNAME_TAKEN: '用户名已被使用',
  SETUP_COMPLETED: '管理员已初始化，请直接登录',
  RATE_LIMITED: '请求过于频繁，请稍后重试',
  UNAUTHORIZED: '登录已过期，请刷新后重新登录',
  NETWORK_ERROR: '无法连接服务器，请检查网络后重试',
  VALIDATION_ERROR: '请检查填写内容是否符合要求',
};
const dateTimeFormat = new Intl.DateTimeFormat('zh-CN', {
  dateStyle: 'medium',
  timeStyle: 'short',
});
export function formatDateTime(value: string | number | Date) {
  return dateTimeFormat.format(new Date(value));
}
export function userDisplayName(u: { username: string; displayName?: string | null }) {
  return u.displayName?.trim() || u.username;
}

export function explain(error: unknown) {
  if (error instanceof ApiError) return reasons[error.code] ?? error.message;
  if (error instanceof DOMException) return '无法访问本地数据，请检查浏览器存储权限及可用空间';
  return error instanceof Error && /[\u4e00-\u9fff]/.test(error.message)
    ? error.message
    : '设备密钥处理失败，请确认使用 HTTPS 且浏览器支持 WebAssembly';
}
