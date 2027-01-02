import { expect, it } from 'vitest';
import {
  dimensions,
  merge,
  deadline,
  duration,
  stamp,
  roomKey,
  HistoryRequests,
  filterRooms,
  tombstone,
  terminalEvent,
  applyReactionEvent,
  payloadPreview,
  hasMentionAllText,
  canUseMentionAll,
  stripMarkdownPreview,
} from './model';

it('筛选忽略大小写和首尾空格，不改变会话次序', () => {
  const rooms = [{ name: 'Dev 讨论' }, { name: '同事' }, { name: 'device' }];
  expect(filterRooms(rooms, ' DEv ')).toEqual([rooms[0], rooms[2]]);
  expect(filterRooms(rooms, ' ')).toEqual(rooms);
});

it('@所有人 文本匹配与群角色权限判定', () => {
  expect(hasMentionAllText('@所有人 今晚开会')).toBe(true);
  expect(hasMentionAllText('通知：@ALL，请查收')).toBe(true);
  expect(hasMentionAllText('请发给 test@all.com')).toBe(false);
  expect(hasMentionAllText('@allen 你好')).toBe(false);

  expect(canUseMentionAll(true, 'member')).toBe(true);
  expect(canUseMentionAll(undefined, 'member')).toBe(true);
  expect(canUseMentionAll(false, 'member')).toBe(false);
  expect(canUseMentionAll(false, 'admin')).toBe(true);
  expect(canUseMentionAll(false, 'owner')).toBe(true);
  expect(stripMarkdownPreview('## **版本更新**\n- 查看 [文档](https://example.com)')).toBe(
    '版本更新 查看 文档',
  );
});

it('其他设备的撤回和销毁通知也留下原位置状态', () => {
  expect(
    terminalEvent({ type: 'group.message.recalled', data: { messageId: 'a' } } as never),
  ).toEqual({ id: 'a', status: 'recalled' });
  expect(
    terminalEvent({ type: 'group.message.destroyed', data: { messageId: 'b' } } as never),
  ).toEqual({ id: 'b', status: 'destroyed' });
  expect(terminalEvent({ type: 'message.expired', data: { messageId: 'c' } } as never)).toEqual({
    id: 'c',
    status: 'destroyed',
  });
  expect(terminalEvent({ type: 'message.new', data: {} } as never)).toBeNull();
});

it('墓碑保留原位置与时间、剔除密文，撤回不被稍后的销毁事件覆盖', () => {
  const m = { id: 'a', createdAt: '2026-01-01', status: 'active', ciphertext: 'secret' };
  const recalled = tombstone(m, 'recalled');
  expect(recalled).toEqual({ ...m, status: 'recalled', ciphertext: null });
  expect(tombstone(recalled, 'destroyed')).toEqual(recalled);
  expect(tombstone({ status: 'active', envelope: { ciphertext: 'secret' } }, 'destroyed')).toEqual({
    status: 'destroyed',
    envelope: null,
  });
});

it('新消息请求尚未返回时先展示有效首屏，后续结果合并且不回退', () => {
  const history = new HistoryRequests();
  const first = history.start(true),
    next = history.start(),
    latest = history.start();
  expect(first.accept()).toBe('replace');
  expect(latest.accept()).toBe('merge');
  expect(next.accept()).toBe('ignore');
  expect(next.canReport()).toBe(false);
});

it('重连使旧分页和错误失效；抢先完成的新消息接管重置', () => {
  const history = new HistoryRequests();
  const previous = history.start(true);
  const page = history.start(false, true);
  const refresh = history.start(true);
  expect(previous.canReport()).toBe(false);
  expect(page.accept()).toBe('ignore');
  expect(history.start().accept()).toBe('replace');
  expect(refresh.accept()).toBe('ignore');
  expect(history.start(false, true).accept()).toBe('merge');
});

it('新请求失败不阻止先前的有效首屏，发送后不让旧快照覆盖消息', () => {
  const history = new HistoryRequests();
  const first = history.start(true);
  expect(history.start().canReport()).toBe(true);
  expect(first.accept()).toBe('replace');
  const stale = history.start(true);
  history.start(true);
  expect(stale.accept()).toBe('ignore');
});

it('长边限幅，缩略图不放大且窄边至少一个像素', () => {
  expect(dimensions(2560, 1440, 1280)).toEqual([1280, 720]);
  expect(dimensions(1, 4000, 320)).toEqual([1, 320]);
  expect(dimensions(120, 200, 320)).toEqual([120, 200]);
});
it('同一消息取最新状态，按时间排列，迟到响应不能复活已移除消息', () => {
  const a = { id: 'a', createdAt: '2026-01-01T00:00:00Z', status: 'active' };
  const b = { ...a, id: 'b', createdAt: '2025-12-31T23:00:00Z' };
  const viewed = { ...a, status: 'viewed' };
  const late = { ...b, id: 'c' };
  expect(merge([a], [b, viewed, late], new Map([['c', 'recalled']]))).toEqual([
    b,
    { ...late, status: 'recalled', envelope: null },
    viewed,
  ]);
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
it('实时表情回应切换计数并生成消息预览摘要', () => {
  const added = applyReactionEvent([], '❤️', true, true);
  expect(added).toEqual([{ emoji: '❤️', count: 1, reacted: true }]);
  const peerAdded = applyReactionEvent(added, '❤️', true, false);
  expect(peerAdded).toEqual([{ emoji: '❤️', count: 2, reacted: true }]);
  const selfRemoved = applyReactionEvent(peerAdded, '❤️', false, true);
  expect(selfRemoved).toEqual([{ emoji: '❤️', count: 1, reacted: false }]);
  expect(payloadPreview({ type: 'text', text: '  hello \n world  ' })).toBe('hello world');
  expect(payloadPreview({ type: 'text', text: '口令 ||secret123|| 勿泄露' })).toBe('口令 •••• 勿泄露');
  const baseAtt = {
    attachmentId: 'a1',
    aadId: 'd1',
    key: btoa(String.fromCharCode(...new Uint8Array(32).fill(1))),
    size: 2048,
    mime: 'application/pdf',
    filename: 'spec.pdf',
  };
  expect(payloadPreview({ type: 'file', attachment: baseAtt })).toBe('[文件] spec.pdf');
  expect(
    payloadPreview({
      type: 'album',
      attachments: [baseAtt, { ...baseAtt, attachmentId: 'a2' }],
      text: '两张图',
    }),
  ).toBe('[相册 · 2 张图片] 两张图');
  expect(
    payloadPreview({
      type: 'voice',
      attachment: { ...baseAtt, mime: 'audio/webm', duration: 7.4 },
    }),
  ).toBe('[语音 7″]');
});
