import { expect, it, vi } from 'vitest';
import { ApiError, connectWebSocket } from './api.js';
import type { CreateMessageRequest, MessageMeta } from '@seplex/shared';
import { deviceNetwork, messageMeta, now, uuid } from './messaging.fixture.js';

function fixture() {
  const { connect, devices } = deviceNetwork();
  const users = new Map<string, Awaited<ReturnType<typeof connect>>['user']>();
  let body: CreateMessageRequest, meta: MessageMeta;
  async function setup(id: string) {
    const client = await connect(id, id[0]!);
    const { api, user, error } = client;
    error.mockImplementation((err) => { throw err; });
    users.set(user.id, user);
    vi.spyOn(api, 'users').mockImplementation(async () => ({
      users: [...users.values()].map((u) => ({
        ...u,
        devices: [...devices].filter(([key]) => key.startsWith(u.id)).map(([id, d]) => ({
          id, name: id, identityKey: d.identityKey, createdAt: now, lastSeenAt: now,
        })),
      })),
    }));
    vi.spyOn(api, 'send').mockImplementation(async (request) => {
      body = request;
      meta = {
        ...messageMeta(user.id, body), senderDeviceId: id, recipientId: body.toUserId,
        retention: body.retention, burn: body.burn,
      };
      return { message: meta };
    });
    const view = <T extends string | null>(revealedAt: T) => ({
      envelope: body.envelopes.find((e) => e.recipientDeviceId === id)!,
      revealedAt, burn: body.burn, destroyAt: null,
    });
    vi.spyOn(api, 'prepare').mockImplementation(async () => view(meta.revealedAt));
    const reveal = vi.spyOn(api, 'reveal').mockImplementation(async () => view(now));
    return { ...client, reveal };
  }
  return { setup, devices, get body() { return body; }, get meta() { return meta; } };
}

it('两台收件设备可准备、确认失败可重试，沿用账号时钟且撤回后拒绝查看', async () => {
  const state = fixture();
  const { setup } = state;
  const a = await setup('a1'),
    a2 = await setup('a2'),
    b = await setup('b1'),
    c = await setup('b2');
  const payload = { type: 'text' as const, text: '不上传明文' };
  const normal = await a.chat.send('b', payload);
  expect(JSON.stringify(state.body)).not.toContain(payload.text);
  // 两台收件设备 b1/b2 + 发送者自己的另一台设备 a2（多端同步）
  expect(state.body.envelopes).toHaveLength(3);
  const envA2 = state.body.envelopes.find((e) => e.recipientDeviceId === 'a2')!;
  expect(await a2.chat.receive({ ...normal, direction: 'out', envelope: envA2 })).toEqual(payload);
  for (const [id, target] of [
    ['b1', b],
    ['b2', c],
  ] as const) {
    const env = state.body.envelopes.find((e) => e.recipientDeviceId === id)!;
    expect(
      await target.chat.receive({ ...normal, direction: 'in', envelope: env }),
    ).toEqual(payload);
    expect(target.db.save).toHaveBeenCalledWith(
      expect.anything(),
      expect.objectContaining({ payload }),
    );
  }
  const burn = await a.chat.send('b', payload, undefined, { mode: 'view_once' });
  const item = { ...burn, direction: 'in' as const, envelope: null };
  b.db.save.mockClear();
  expect(await b.chat.receive(item)).toBeNull();
  expect(b.reveal).not.toHaveBeenCalled();
  expect(await b.chat.prepare(item)).toEqual(payload);
  expect(b.chat.deadline(item.id)).toBeNull();
  expect(b.reveal).not.toHaveBeenCalled();
  b.reveal.mockRejectedValueOnce(new Error('离线'));
  await expect(b.chat.confirm(item)).rejects.toThrow('离线');
  expect(await b.chat.prepare(item)).toEqual(payload);
  await b.chat.confirm(item);
  expect(b.chat.deadline(item.id)).toBe(Date.parse(now) + 1800000);
  state.meta.revealedAt = now;
  expect(await c.chat.prepare(item)).toEqual(payload);
  expect(c.chat.deadline(item.id)).toBe(Date.parse(now) + 1800000);
  expect(c.reveal).not.toHaveBeenCalled();
  expect(b.db.save.mock.calls.every((call) => !call[1])).toBe(true);
  expect(a.db.put).toHaveBeenCalledTimes(1);
  await b.chat.handleEvent({
    type: 'message.recalled',
    data: { id: item.id, messageId: item.id, recalledAt: now },
  });
  expect(b.remove).toHaveBeenCalledWith(item.id);
  expect(await b.chat.prepare(item)).toBeNull();
});

const text = { type: 'text' as const, text: '消息' };

it('己方首台设备缺少一次性密钥不影响后续设备自同步', async () => {
  const state = fixture();
  const a = await state.setup('a1');
  for (const id of ['a2', 'a3', 'b1']) await state.setup(id);
  state.devices.get('a2')!.oneTimeKeys.length = 0;
  await a.chat.send('b', text);
  expect(state.body.envelopes.map((e) => e.recipientDeviceId)).toEqual(['b1', 'a3']);
});

it('并发预热合并，自聊复用；设备变化和断线后重新获取', async () => {
  const { setup } = fixture();
  const { api, chat } = await setup('a1');
  await Promise.all([chat.directory(), chat.directory()]);
  await chat.send('a', text);
  expect(api.users).toHaveBeenCalledTimes(1);
  const [request] = vi.mocked(api.send).mock.calls[0]!;
  expect(request).toMatchObject({ envelopes: [], clientMessageId: expect.stringMatching(uuid) });
  expect(request).not.toHaveProperty('validateDevices');
  await chat.handleEvent({
    type: 'device.key_changed',
    data: { userId: 'a', deviceId: 'a2', reason: 'device_added' },
  });
  await chat.directory();
  expect(api.users).toHaveBeenCalledTimes(2);
  vi.stubGlobal('location', { href: 'https://example.org/' });
  vi.stubGlobal('navigator', { onLine: true });
  let disconnect!: () => void;
  vi.stubGlobal('WebSocket', class {
    set onclose(fn: () => void) { disconnect = fn; }
    close() {}
  });
  const socket = connectWebSocket(chat.deviceId, vi.fn());
  try {
    await chat.directory();
    const before = vi.mocked(api.users).mock.calls.length;
    disconnect();
    await chat.directory();
    expect(api.users).toHaveBeenCalledTimes(before + 1);
  } finally {
    socket.close();
    vi.unstubAllGlobals();
  }
});

it('请求失败可重新预热；设备事件发生后晚到的旧响应不会覆盖新列表', async () => {
  const { setup } = fixture();
  const { api, chat } = await setup('a1');
  const users = vi.mocked(api.users);
  users.mockRejectedValueOnce(new Error('离线'));
  await expect(chat.directory()).rejects.toThrow('离线');
  let finish!: () => void;
  users.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ users: [] });
  }));
  const stale = chat.directory();
  await setup('a2');
  await chat.handleEvent({
    type: 'device.key_changed',
    data: { userId: 'a', deviceId: 'a2', reason: 'device_added' },
  });
  await chat.directory();
  finish();
  await stale;
  await chat.send('a', text);
  expect(users).toHaveBeenCalledTimes(3);
  expect(vi.mocked(api.send).mock.calls[0]![0].envelopes[0]?.recipientDeviceId).toBe('a2');
});

it('设备冲突刷新后重新加密，保留客户端 ID，最多重试一次', async () => {
  const { setup } = fixture();
  const { api, chat } = await setup('a1');
  await setup('b1');
  await chat.directory();
  await setup('b2');
  const conflict = new ApiError('VALIDATION_ERROR', '设备变化', 409);
  const send = vi.mocked(api.send).mockRejectedValueOnce(conflict);
  const clientMessageId = crypto.randomUUID();
  await chat.send('b', text, undefined, undefined, null, clientMessageId);
  const [first, second] = send.mock.calls.map(([body]) => body);
  for (const request of [first, second]) {
    expect(request?.clientMessageId).toBe(clientMessageId);
    expect(request).not.toHaveProperty('validateDevices');
  }
  expect(first!.envelopes).toHaveLength(1);
  expect(second!.envelopes.map((e) => e.recipientDeviceId)).toEqual(['b1', 'b2']);
  expect(first!.envelopes[0]).not.toEqual(second!.envelopes[0]);
  send.mockRejectedValue(conflict);
  await expect(chat.send('b', text)).rejects.toBe(conflict);
  expect(send).toHaveBeenCalledTimes(4);
  const generated = send.mock.calls[2]![0].clientMessageId;
  expect(generated).toMatch(uuid);
  expect(send.mock.calls[3]![0].clientMessageId).toBe(generated);
  send.mockRejectedValue(new ApiError('NETWORK_ERROR', '离线'));
  await expect(chat.send('b', text)).rejects.toThrow('离线');
  expect(send).toHaveBeenCalledTimes(5);
  expect(send.mock.calls[4]![0].clientMessageId).not.toBe(generated);
});

it('发送越过等待中的历史任务，不抢占执行中的任务，两个队列各自保序', async () => {
  const { setup } = fixture();
  const { chat, db } = await setup('a1');
  const meta = await chat.send('a', text);
  const order: string[] = [];
  let unblock!: () => void;
  const blocked = new Promise<void>((resolve) => { unblock = resolve; });
  let started!: () => void;
  const ready = new Promise<void>((resolve) => { started = resolve; });
  db.get.mockImplementation(async (id: string) => {
    order.push(id);
    started();
    await blocked;
    order.push(id + '完成');
  });
  db.put.mockImplementation(({ payload }) => order.push(payload.text));
  const history = ['1', '2', '3'].map((id) =>
    chat.receive({ ...meta, id, direction: 'out', envelope: null }),
  );
  await ready;
  const sends = ['a', 'b'].map((value) => chat.send('a', { ...text, text: value }));
  unblock();
  await Promise.all([...history, ...sends]);
  expect(order).toEqual(['1', '1完成', 'a', 'b', '2', '2完成', '3', '3完成']);
});
