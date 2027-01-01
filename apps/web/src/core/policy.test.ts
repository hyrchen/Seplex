import { expect, it, vi, afterEach } from 'vitest';
import { expiresAt, resolveRetention, burnState, burnDeadline, scheduleExpiry } from './policy.js';
it('刷新、乱序 prepare 与清理宽限均不延后展示截止时间', () => {
  const m = { burn: { mode: 'seconds', seconds: 5 }, expiresAt: null, revealedAt: null } as const;
  const pending = { revealedAt: null, destroyAt: null };
  const clock = {
    revealedAt: new Date(3000).toISOString(),
    destroyAt: new Date(38000).toISOString(),
  };
  expect(burnDeadline(m, pending)).toBeNull();
  expect(burnDeadline(m, clock)).toBe(8000);
  expect(burnDeadline(m, pending, 8000)).toBe(8000);
  expect(burnDeadline({ ...m, revealedAt: new Date(1000).toISOString() }, clock)).toBe(6000);
  expect(burnDeadline(m, clock, 5000)).toBe(5000);
  expect(burnDeadline({ ...m, expiresAt: new Date(4000).toISOString() }, clock)).toBe(4000);
});
afterEach(() => vi.useRealTimers());
it('会话优先、单条不可超过上限，校验时间范围', () => {
  const global = { mode: 'duration', seconds: 60 } as const,
    peer = { ...global, seconds: 10 },
    forever = { mode: 'forever' } as const;
  expect(resolveRetention(global, peer)).toEqual(peer);
  expect(resolveRetention(global, undefined, peer)).toEqual(peer);
  expect(() => resolveRetention(global, peer, global)).toThrow();
  expect(() => resolveRetention(global, undefined, forever)).toThrow();
  expect(expiresAt(global, 0)).toBe(60000);
  expect(expiresAt(forever, 0)).toBeNull();
  const at = { mode: 'at', at: new Date(10).toISOString() } as const;
  expect(expiresAt(at, 0)).toBe(10);
  expect(() => expiresAt(at, 11)).toThrow();
  expect(() => expiresAt({ ...global, seconds: 0 }, 0)).toThrow();
});
it('查看一次关闭即焚，秒数从服务端首次查看起算', () => {
  vi.useFakeTimers();
  vi.setSystemTime(0);
  const once = { mode: 'view_once' } as const,
    sec = { mode: 'seconds', seconds: 3 } as const;
  expect(burnState(once, null).state).toBe('hidden');
  expect(burnState(once, 0).state).toBe('visible');
  expect(burnState(once, 0, true).state).toBe('gone');
  const cb = vi.fn();
  scheduleExpiry(burnState(sec, 0).deadline, cb);
  vi.advanceTimersByTime(2001);
  expect(burnState(sec, 0).remaining).toBe(1);
  expect(cb).not.toHaveBeenCalled();
  vi.advanceTimersByTime(999);
  expect(cb).toHaveBeenCalledOnce();
  expect(burnState(sec, 0).state).toBe('gone');
  expect(() => burnState({ ...sec, seconds: 86401 }, 0)).toThrow();
});
