import { expect, it, vi } from 'vitest';
import { ApiClient, ApiError, connectWebSocket } from './api.js';
import { openMessaging } from './messaging.js';
import type { Storage } from './storage.js';
import type { CreateDeviceRequest, CreateMessageRequest, MessageMeta } from '@seplex/shared';

function fixture() {
  const users = ['a', 'b'].map((id) => ({
    id,
    username: id,
    displayName: null,
    bio: null,
    role: 'user' as const,
    avatarId: null,
  }));
  const devices = new Map<string, CreateDeviceRequest>();
  const now = new Date().toISOString();
  let body: CreateMessageRequest, meta: MessageMeta;
  const setup = async (index: number, id: string) => {
    const api = new ApiClient();
    const user = users[index]!;
    vi.spyOn(api, 'createDevice').mockImplementation(async (d) => {
      devices.set(id, d);
      return {
        device: { id, userId: user.id, name: d.name, identityKey: d.identityKey, createdAt: now },
      };
    });
    vi.spyOn(api, 'users').mockImplementation(async () => ({
      users: users.map((u) => ({
        ...u,
        devices: [...devices]
          .filter(([key]) => key.startsWith(u.id))
          .map(([key, d]) => ({
            id: key,
            name: key,
            identityKey: d.identityKey,
            createdAt: now,
            lastSeenAt: now,
          })),
      })),
    }));
    vi.spyOn(api, 'claim').mockImplementation(async (q) => ({
      devices: q.deviceIds.map((key) => ({
        id: key,
        userId: q.userId,
        identityKey: devices.get(key)!.identityKey,
        oneTimeKey: devices.get(key)!.oneTimeKeys[0]!,
      })),
    }));
    vi.spyOn(api, 'replenish').mockResolvedValue({ count: 50 });
    vi.spyOn(api, 'send').mockImplementation(async (request) => {
      body = request;
      meta = {
        id: crypto.randomUUID(),
        senderId: user.id,
        senderDeviceId: id,
        recipientId: 'b',
        replyToId: body.replyToId ?? null,
        replyCount: 0,
        status: 'active',
        createdAt: now,
        editedAt: null,
        editCount: 0,
        retention: body.retention,
        burn: body.burn,
        expiresAt: null,
        revealedAt: null,
        destroyedAt: null,
        recalledAt: null,
        hasAttachments: false,
        readCount: 1,
        reactions: [],
      };
      return { message: meta };
    });
    vi.spyOn(api, 'prepare').mockImplementation(async () => ({
      envelope: body.envelopes.find((e) => e.recipientDeviceId === id)!,
      revealedAt: meta.revealedAt,
      burn: body.burn,
      destroyAt: null,
    }));
    const reveal = vi.spyOn(api, 'reveal').mockImplementation(async () => ({
      envelope: body.envelopes.find((e) => e.recipientDeviceId === id)!,
      revealedAt: now,
      burn: body.burn,
      destroyAt: null,
    }));
    const db = {
      cleanup: vi.fn(),
      load: vi.fn(),
      save: vi.fn(),
      preference: vi.fn(),
      put: vi.fn(),
      get: vi.fn(),
      deleteMessage: vi.fn(),
      close: vi.fn(),
    };
    const removed = vi.fn();
    const chat = await openMessaging(
      api,
      user,
      id,
      removed,
      (err) => {
        throw err;
      },
      db as unknown as Storage,
    );
    return { chat, db, api, reveal, removed };
  };
  return {
    setup,
    now,
    get body() { return body; },
    get meta() { return meta; },
  };
}

it('两台收件设备可准备、确认失败可重试，沿用账号时钟且撤回后拒绝查看', async () => {
  const state = fixture();
  const { setup, now } = state;
  const a = await setup(0, 'a1'),
    a2 = await setup(0, 'a2'),
    b = await setup(1, 'b1'),
    c = await setup(1, 'b2');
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
  expect(b.removed).toHaveBeenCalledWith(item.id);
  expect(await b.chat.prepare(item)).toBeNull();
  for (const client of [a, a2, b, c]) await client.chat.dispose();
});

const text = { type: 'text' as const, text: '消息' };

it('己方首台设备缺少一次性密钥不影响后续设备自同步', async () => {
  const state = fixture();
  const a = await state.setup(0, 'a1');
  const second = await state.setup(0, 'a2');
  const third = await state.setup(0, 'a3');
  const b = await state.setup(1, 'b1');
  const claim = vi.mocked(a.api.claim).getMockImplementation()!;
  vi.mocked(a.api.claim).mockImplementation(async (request) => {
    const result = await claim(request);
    for (const device of result.devices) if (device.id === 'a2') device.oneTimeKey = null;
    return result;
  });
  await a.chat.send('b', text);
  expect(state.body.envelopes.map((e) => e.recipientDeviceId)).toEqual(['b1', 'a3']);
  await Promise.all([a, second, third, b].map((c) => c.chat.dispose()));
});

it('并发预热合并，自聊复用；设备变化和断线后重新获取', async () => {
  const { setup } = fixture();
  const { api, chat } = await setup(0, 'a1');
  await Promise.all([chat.directory(), chat.directory()]);
  await chat.send('a', text);
  expect(api.users).toHaveBeenCalledTimes(1);
  expect(api.send).toHaveBeenCalledWith(expect.objectContaining({ envelopes: [], validateDevices: true }));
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
    await chat.dispose();
  }
});

it('请求失败可重新预热；设备事件发生后晚到的旧响应不会覆盖新列表', async () => {
  const { setup } = fixture();
  const { api, chat } = await setup(0, 'a1');
  const users = vi.mocked(api.users);
  users.mockRejectedValueOnce(new Error('离线'));
  await expect(chat.directory()).rejects.toThrow('离线');
  let finish!: () => void;
  users.mockImplementationOnce(() => new Promise((resolve) => {
    finish = () => resolve({ users: [] });
  }));
  const stale = chat.directory();
  const a2 = await setup(0, 'a2');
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
  await Promise.all([chat.dispose(), a2.chat.dispose()]);
});

it('设备冲突刷新后重新加密，保留客户端 ID，最多重试一次', async () => {
  const { setup } = fixture();
  const { api, chat } = await setup(0, 'a1');
  const b = await setup(1, 'b1');
  await chat.directory();
  const c = await setup(1, 'b2');
  const conflict = new ApiError('VALIDATION_ERROR', '设备变化', 409);
  const send = vi.mocked(api.send).mockRejectedValueOnce(conflict);
  const clientMessageId = crypto.randomUUID();
  await chat.send('b', text, undefined, undefined, null, clientMessageId);
  const [first, second] = send.mock.calls.map(([body]) => body);
  expect(first).toMatchObject({ validateDevices: true, clientMessageId });
  expect(second).toMatchObject({ validateDevices: true, clientMessageId });
  expect(first!.envelopes).toHaveLength(1);
  expect(second!.envelopes.map((e) => e.recipientDeviceId)).toEqual(['b1', 'b2']);
  expect(first!.envelopes[0]).not.toEqual(second!.envelopes[0]);
  send.mockRejectedValue(conflict);
  await expect(chat.send('b', text)).rejects.toBe(conflict);
  expect(send).toHaveBeenCalledTimes(4);
  send.mockRejectedValue(new ApiError('NETWORK_ERROR', '离线'));
  await expect(chat.send('b', text)).rejects.toThrow('离线');
  expect(send).toHaveBeenCalledTimes(5);
  await Promise.all([chat.dispose(), b.chat.dispose(), c.chat.dispose()]);
});

it('发送越过等待中的历史任务，不抢占执行中的任务，两个队列各自保序', async () => {
  const { setup } = fixture();
  const { chat, db } = await setup(0, 'a1');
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
  await chat.dispose();
});
