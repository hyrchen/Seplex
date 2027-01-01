import {
  burnPolicySchema,
  retentionPolicySchema,
  type RetentionPolicy,
  type BurnPolicy,
} from '@seplex/shared';
// 内部时间统一为 Unix 毫秒，null 表示无期限。
export function expiresAt(policy: RetentionPolicy, now = Date.now()) {
  const p = retentionPolicySchema.parse(policy);
  if (p.mode === 'forever') return null;
  const end = p.mode === 'at' ? Date.parse(p.at) : now + p.seconds * 1000;
  if (!Number.isFinite(end) || end <= now) throw new RangeError('到期时间必须在未来');
  return end;
}
export function resolveRetention(
  global: RetentionPolicy,
  peer?: RetentionPolicy,
  single?: RetentionPolicy,
  now = Date.now(),
) {
  const cap = peer ?? global;
  const limit = expiresAt(cap, now) ?? Infinity;
  if (single && (expiresAt(single, now) ?? Infinity) > limit)
    throw new RangeError('单条保留时间超过生效上限');
  return retentionPolicySchema.parse(single ?? cap);
}
export function burnState(
  burn: BurnPolicy,
  revealed: number | null,
  closed = false,
  now = Date.now(),
) {
  const p = burnPolicySchema.parse(burn);
  const deadline =
    revealed === null || p.mode === 'off'
      ? null
      : revealed + 1000 * (p.mode === 'seconds' ? p.seconds : 1800);
  const remaining = deadline === null ? null : Math.max(0, Math.ceil((deadline - now) / 1000));
  const state =
    p.mode === 'off'
      ? 'visible'
      : revealed === null
        ? 'hidden'
        : closed || remaining === 0
          ? 'gone'
          : 'visible';
  return { state, remaining, deadline };
}
// 历史、prepare、reveal 可能交错返回；重试只能缩短已有时限，不能把清理宽限当作展示时间。
export function burnDeadline(
  m: { burn: BurnPolicy; revealedAt: string | null; expiresAt: string | null },
  result: { revealedAt: string | null; destroyAt: string | null },
  previous?: number,
) {
  const start = Math.min(
    m.revealedAt ? Date.parse(m.revealedAt) : Infinity,
    result.revealedAt ? Date.parse(result.revealedAt) : Infinity,
  );
  if (!Number.isFinite(start)) return previous ?? null;
  return Math.min(
    previous ?? Infinity,
    burnState(m.burn, start).deadline ?? Infinity,
    m.expiresAt ? Date.parse(m.expiresAt) : Infinity,
    result.destroyAt ? Date.parse(result.destroyAt) : Infinity,
  );
}
// 长期限分段安排，避免浏览器定时器 32 位溢出。
export function scheduleExpiry(end: number | null, cb: () => void) {
  let handle: ReturnType<typeof setTimeout> | undefined;
  function check() {
    if (end === null) return;
    const delay = end - Date.now();
    if (delay <= 0) cb();
    else handle = setTimeout(check, Math.min(delay, 2147483647));
  }
  check();
  return () => clearTimeout(handle);
}
