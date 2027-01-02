import { expect, it, vi } from 'vitest';
import { ApiClient } from './api.js';
import { openMessaging } from './messaging.js';
import type { Storage } from './storage.js';
import type { CreateDeviceRequest, CreateMessageRequest, MessageMeta } from '@seplex/shared';

it('两台收件设备可准备、确认失败可重试，沿用账号时钟且撤回后拒绝查看', async () => {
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
    return { chat, db, reveal, removed };
  };
  const a = await setup(0, 'a1'),
    a2 = await setup(0, 'a2'),
    b = await setup(1, 'b1'),
    c = await setup(1, 'b2');
  const payload = { type: 'text' as const, text: '不上传明文' };
  const normal = await a.chat.send('b', payload);
  expect(JSON.stringify(body!)).not.toContain(payload.text);
  // 两台收件设备 b1/b2 + 发送者自己的另一台设备 a2（多端同步）
  expect(body!.envelopes).toHaveLength(3);
  const envA2 = body!.envelopes.find((e) => e.recipientDeviceId === 'a2')!;
  expect(await a2.chat.receive({ ...normal, direction: 'out', envelope: envA2 })).toEqual(payload);
  for (const [id, target] of [
    ['b1', b],
    ['b2', c],
  ] as const) {
    const env = body!.envelopes.find((e) => e.recipientDeviceId === id)!;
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
  meta!.revealedAt = now;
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
