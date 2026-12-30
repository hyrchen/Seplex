import { expect, it } from 'vitest';
import { dimensions, merge, deadline, duration, stamp, roomKey } from './model';

it('长边限幅，缩略图不放大且窄边至少一个像素', () => {
  expect(dimensions(2560, 1440, 1280)).toEqual([1280, 720]);
  expect(dimensions(1, 4000, 320)).toEqual([1, 320]);
  expect(dimensions(120, 200, 320)).toEqual([120, 200]);
});
it('同一消息取最新状态，按时间排列，迟到响应不能复活已移除消息', () => {
  const a = { id: 'a', createdAt: '2026-01-01T00:00:00Z', status: 'active' };
  const b = { ...a, id: 'b', createdAt: '2025-12-31T23:00:00Z' };
  const viewed = { ...a, status: 'viewed' };
  expect(merge([a], [b, viewed, { ...b, id: 'c' }], new Set(['c']))).toEqual([b, viewed]);
});
it('群首次查看计时和自动删除取更早，未查看不启动', () => {
  const m = { burn: { mode: 'seconds' as const, seconds: 5 }, revealedAt: null, expiresAt: null };
  expect(deadline(m)).toBe(Infinity);
  const viewed = { ...m, revealedAt: new Date(1000).toISOString() };
  expect(deadline(viewed)).toBe(6000);
  expect(deadline({ ...viewed, expiresAt: new Date(4000).toISOString() })).toBe(4000);
});
it('自定义时间拒绝越界与小数，群偏好与私聊隔离', () => {
  expect(duration('1440', 60, 86400)).toBe(86400);
  for (const v of ['0', '1441', '1.5', '']) expect(() => duration(v, 60, 86400)).toThrow();
  expect(roomKey({ group: true, id: 'g' })).toBe('group:g');
  expect(roomKey({ group: false, id: 'p' })).toBe('p');
});
it('当天显示本地时分，空时间不伪造消息', () => {
  const time = new Date(2026, 1, 1, 9, 5);
  expect(stamp(time.toISOString(), time)).toBe('09:05');
  expect(stamp(null)).toBe('暂无消息');
});
