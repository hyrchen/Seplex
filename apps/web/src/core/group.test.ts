import { expect, it, vi } from 'vitest';
import type { CreateDeviceRequest, GroupDetail, GroupMessageListItem } from '@seplex/shared';
import { ApiClient, parseWsEvent } from './api.js';
import { openMessaging } from './messaging.js';
import type { LocalDevice, Storage } from './storage.js';
import { Megolm, type Inbound, type Outbound } from './megolm.js';
import { needsRotation } from './group.js';

const now = new Date().toISOString();
const group: GroupDetail = {
  id: 'g',
  name: '群',
  description: null,
  ownerId: 'a',
  avatarId: null,
  autoClearDays: null,
  muteAll: false,
  createdAt: now,
  members: [],
};
function member(id: string, identityKey: string): GroupDetail['members'][number] {
  return {
    userId: id,
    username: id,
    displayName: null,
    bio: null,
    avatarId: null,
    role: id === 'a' ? 'owner' : 'member',
    mutedUntil: null,
    joinedAt: now,
    devices: [{ id, name: id, identityKey, createdAt: now }],
  };
}
it('真实 Megolm：pickle 恢复、乱序、防重放、身份和密文认证', async () => {
  const key = crypto.getRandomValues(new Uint8Array(32));
  const m = await Megolm.open(key);
  const out = m.createOutboundSession();
  const meta = {
    group: { ...group, members: [member('a', 'alice')] },
    senderDeviceId: 'a',
    identityKey: 'alice',
    sessionId: out.sessionId,
  };
  for (const change of [{ sessionId: 'bad' }, { senderDeviceId: 'x' }, { identityKey: 'x' }])
    expect(() => m.importInboundSession(out.sessionKey, { ...meta, ...change })).toThrow();
  const inc = m.importInboundSession(out.sessionKey, meta);
  expect(inc.firstKnownIndex).toBe(0);
  const first = m.encrypt(out, '一');
  const restored = await Megolm.open(key);
  const second = restored.encrypt({ sessionId: out.sessionId, pickle: first.pickle }, '二');
  expect(second.messageIndex).toBe(1);
  expect(() =>
    m.decrypt(inc, second.ciphertext.slice(0, 15) + '!!!!' + second.ciphertext.slice(19)),
  ).toThrow();
  const changed =
    second.ciphertext.slice(0, 15) +
    (second.ciphertext[15] === 'A' ? 'B' : 'A') +
    second.ciphertext.slice(16);
  expect(() => m.decrypt(inc, changed)).toThrow();
  const later = m.decrypt(inc, second.ciphertext);
  expect(later.plaintext).toBe('二');
  expect(() => restored.decrypt(later.session, second.ciphertext)).toThrowError(
    expect.objectContaining({ code: 'REPLAY' }),
  );
  expect(restored.decrypt(later.session, first.ciphertext).plaintext).toBe('一');
  m.free();
  restored.free();
});
it('成员变更、百条、七天轮换', () => {
  const state = { createdAt: 0, messageCount: 99, membershipChanged: false, now: 1 };
  expect(needsRotation(state)).toBe(false);
  for (const change of [{ membershipChanged: true }, { messageCount: 100 }, { now: 604800000 }])
    expect(needsRotation({ ...state, ...change })).toBe(true);
});

async function room() {
  const devices = new Map<string, CreateDeviceRequest>();
  const keys = new Map<string, Awaited<ReturnType<ApiClient['groupSessionKeys']>>['sessionKeys']>();
  const messages: GroupMessageListItem[] = [];
  const detail = { ...group, members: [...group.members] };
  async function join(id: string) {
    const api = new ApiClient();
    vi.spyOn(api, 'createDevice').mockImplementation(async (d) => {
      devices.set(id, d);
      detail.members.push(member(id, d.identityKey));
      return { device: { id, userId: id, name: id, identityKey: d.identityKey, createdAt: now } };
    });
    vi.spyOn(api, 'claim').mockImplementation(async (q) => ({
      devices: q.deviceIds.map((k) => ({
        id: k,
        userId: q.userId,
        identityKey: devices.get(k)!.identityKey,
        oneTimeKey: devices.get(k)!.oneTimeKeys.shift()!,
      })),
    }));
    vi.spyOn(api, 'replenish').mockResolvedValue({ count: 1 });
    vi.spyOn(api, 'group').mockImplementation(async () => ({ group: structuredClone(detail) }));
    vi.spyOn(api, 'postGroupSessionKeys').mockImplementation(async (_, body) => {
      for (const { recipientDeviceId, ...env } of body.envelopes) {
        expect(recipientDeviceId).not.toBe(id);
        keys.set(recipientDeviceId, [
          ...(keys.get(recipientDeviceId) ?? []),
          {
            ...env,
            id: crypto.randomUUID(),
            senderDeviceId: id,
            sessionId: body.sessionId,
            createdAt: now,
          },
        ]);
      }
      return { stored: body.envelopes.length };
    });
    vi.spyOn(api, 'groupSessionKeys').mockImplementation(async () => ({
      sessionKeys: keys.get(id) ?? [],
    }));
    vi.spyOn(api, 'sendGroupMessage').mockImplementation(async (groupId, body) => {
      const message: GroupMessageListItem = {
        ...body,
        id: crypto.randomUUID(),
        groupId,
        senderId: id,
        replyToId: body.replyToId ?? null,
        replyCount: 0,
        status: 'active',
        createdAt: now,
        editedAt: null,
        editCount: 0,
        expiresAt: null,
        revealedAt: null,
        recalledAt: null,
        destroyedAt: null,
        hasAttachments: !!body.attachmentIds?.length,
        readCount: 1,
        reactions: [],
      };
      messages.push(message);
      return { message };
    });
    vi.spyOn(api, 'prepareGroupMessage').mockImplementation(async (_, mid) => {
      const m = messages.find((m) => m.id === mid)!;
      return {
        ciphertext: m.ciphertext!,
        sessionId: m.sessionId,
        burn: m.burn,
        revealedAt: m.revealedAt,
        destroyAt: null,
      };
    });
    vi.spyOn(api, 'revealGroupMessage').mockImplementation(async (_, mid) => {
      const m = messages.find((m) => m.id === mid)!;
      return {
        ciphertext: m.ciphertext!,
        sessionId: m.sessionId,
        burn: m.burn,
        revealedAt: new Date().toISOString(),
        destroyAt: null,
      };
    });
    const incoming = new Map<string, Inbound>();
    let outbound: Outbound | undefined;
    const db = {
      cleanup: vi.fn(),
      load: vi.fn(),
      close: vi.fn(),
      preference: vi.fn(),
      save: vi.fn(
        async (
          _: LocalDevice,
          _cache: unknown,
          update?: { inbound?: Inbound; outbound?: Outbound },
        ) => {
          if (update?.inbound)
            incoming.set(update.inbound.sessionId, structuredClone(update.inbound));
          if (update?.outbound) outbound = structuredClone(update.outbound);
        },
      ),
      getInbound: async (_: string, _sender: string, sid: string) =>
        structuredClone(incoming.get(sid)),
      getOutbound: async () => structuredClone(outbound),
    };
    const error = vi.fn(),
      remove = vi.fn();
    const chat = await openMessaging(
      api,
      { id, username: id, displayName: null, bio: null, role: 'user', avatarId: null },
      id,
      remove,
      error,
      db as unknown as Storage,
    );
    const send = async (text: string) => {
      await chat.groups.sendGroupMessage({
        groupId: 'g',
        senderDeviceId: id,
        payload: { type: 'text', text },
      });
      return messages.at(-1)!;
    };
    return { chat, send, api, db, error, remove, ...chat.groups };
  }
  return { join, detail, keys, messages };
}
it('群聊转发客户端消息 ID', async () => {
  const { join } = await room();
  const a = await join('a');
  const clientMessageId = crypto.randomUUID();
  await a.sendGroupMessage({
    groupId: 'g', senderDeviceId: 'a', payload: { type: 'text', text: '消息' }, clientMessageId,
  });
  expect(a.api.sendGroupMessage).toHaveBeenCalledWith('g', expect.objectContaining({ clientMessageId }));
  await a.chat.dispose();
});

it('三端真实 Olm 分发、多发送方、加入与移除后拒绝跨会话解密', async () => {
  const { join, detail, keys } = await room();
  const a = await join('a'),
    b = await join('b'),
    c = await join('c');
  const m = await a.send('首条'),
    n = await a.send('第二条');
  expect(m.sessionId).toBe(n.sessionId);
  keys.get('b')!.unshift({ ...keys.get('b')![0]!, ciphertext: 'AAAA' });
  for (const client of [b, c]) {
    await client.syncGroupSessionKeys('g');
    await client.syncGroupSessionKeys('g');
    expect(await client.decryptGroupMessage(n)).toEqual({ type: 'text', text: '第二条' });
    expect(await client.decryptGroupMessage(m)).toEqual({ type: 'text', text: '首条' });
    await expect(client.decryptGroupMessage({ ...m, id: 'replay' })).rejects.toMatchObject({
      code: 'REPLAY',
    });
  }
  expect(b.error).toHaveBeenCalled();
  const replies = [await b.send('B'), await c.send('C')];
  for (const client of [a, b, c]) {
    await client.syncGroupSessionKeys('g');
    for (const reply of replies)
      expect(await client.decryptGroupMessage(reply)).toMatchObject({
        text: reply.senderId.toUpperCase(),
      });
  }
  const d = await join('d');
  const fresh = await a.send('加入后');
  expect(fresh.sessionId).not.toBe(m.sessionId);
  await d.syncGroupSessionKeys('g');
  await expect(d.decryptGroupMessage(m)).rejects.toMatchObject({ code: 'NO_SESSION' });
  expect(await d.decryptGroupMessage(fresh)).toMatchObject({ text: '加入后' });
  detail.members = detail.members.filter((x) => x.userId !== 'b');
  const count = keys.get('b')!.length;
  for (const client of [a, c]) {
    const next = await client.send('移除后');
    await expect(b.decryptGroupMessage(next)).rejects.toMatchObject({ code: 'NO_SESSION' });
    await d.syncGroupSessionKeys('g');
    expect(await d.decryptGroupMessage(next)).toMatchObject({ text: '移除后' });
  }
  expect(keys.get('b')).toHaveLength(count);
  for (const client of [a, b, c, d]) await client.chat.dispose();
});
it('视频与缩略图只暴露绑定 ID，改写策略不可解密，历史可重读', async () => {
  const { join, messages } = await room();
  const a = await join('a'),
    b = await join('b');
  const ref = {
    attachmentId: 'video',
    aadId: 'aad',
    filename: '私密文件.mp4',
    mime: 'video/mp4',
    size: 20,
    key: btoa('z'.repeat(32)),
  };
  const payload = {
    type: 'video' as const,
    attachment: {
      ...ref,
      duration: 7,
      thumbnail: { ...ref, attachmentId: 'thumb', key: btoa('t'.repeat(32)), mime: 'image/png' },
    },
  };
  await a.sendGroupMessage({ groupId: 'g', senderDeviceId: 'a', payload });
  const item = messages[0]!;
  expect(item).toMatchObject({ attachmentIds: ['video', 'thumb'] });
  expect(JSON.stringify(item)).not.toContain(ref.key);
  expect(JSON.stringify(item)).not.toContain(ref.filename);
  await b.syncGroupSessionKeys('g');
  await expect(
    b.decryptGroupMessage({ ...item, retention: { mode: 'duration', seconds: 5 } }),
  ).rejects.toMatchObject({ code: 'INVALID_PAYLOAD' });
  expect(await b.decryptGroupMessage(item)).toEqual(payload);
  expect(await b.decryptGroupMessage(item)).toEqual(payload);
  await a.chat.dispose();
  await b.chat.dispose();
});
it('群密钥 REST 路径、请求头和请求体', async () => {
  const request = vi
    .fn<typeof fetch>()
    .mockResolvedValueOnce(Response.json({ stored: 1 }))
    .mockResolvedValueOnce(Response.json({ sessionKeys: [] }));
  const api = new ApiClient('a', request);
  const body = {
    senderDeviceId: 'a',
    sessionId: 's',
    envelopes: [{ recipientDeviceId: 'b', olmType: 0 as const, ciphertext: 'AAAA' }],
  };
  await api.postGroupSessionKeys('g/h', body);
  await api.groupSessionKeys('g/h');
  for (const [path, init] of request.mock.calls) {
    expect(path).toBe('/api/groups/g%2Fh/session-keys');
    const headers = new Headers(init?.headers);
    expect(headers.get('x-seplex-device-id')).toBe('a');
    expect(headers.get('x-seplex-client')).toBe('web');
  }
  expect(request.mock.calls[0]![1]).toMatchObject({ method: 'POST', body: JSON.stringify(body) });
  expect(request.mock.calls[1]![1]?.method).toBe('GET');
});
it('群策略、阅后即焚显式查看、事件清理且不持久化明文', async () => {
  const { join, messages } = await room();
  const a = await join('a'),
    b = await join('b');
  const body = {
    groupId: 'g',
    senderDeviceId: 'a',
    payload: { type: 'text' as const, text: '密文里的内容' },
  };
  a.db.preference.mockResolvedValue({ mode: 'duration', seconds: 60 });
  await expect(a.sendGroupMessage({ ...body, retention: { mode: 'forever' } })).rejects.toThrow();
  await expect(
    a.sendGroupMessage({ ...body, burn: { mode: 'seconds', seconds: 0 } }),
  ).rejects.toThrow();
  await a.sendGroupMessage({ ...body, burn: { mode: 'view_once' } });
  const item = { ...messages[0]!, ciphertext: null };
  await b.syncGroupSessionKeys('g');
  expect(b.api.revealGroupMessage).not.toHaveBeenCalled();
  expect(await b.decryptGroupMessage(item)).toEqual(body.payload);
  expect(b.api.prepareGroupMessage).toHaveBeenCalledWith('g', item.id);
  expect(b.api.revealGroupMessage).not.toHaveBeenCalled();
  expect(b.deadline(item.id)).toBeNull();
  expect(await b.decryptGroupMessage(item)).toEqual(body.payload);
  await b.confirmGroupMessage(item);
  const end = b.deadline(item.id);
  expect(end).toBeGreaterThan(Date.now());
  expect(b.api.revealGroupMessage).toHaveBeenCalledTimes(1);
  await b.decryptGroupMessage(item);
  expect(b.deadline(item.id)).toBe(end);
  expect(JSON.stringify([messages, b.db.save.mock.calls])).not.toContain(body.payload.text);
  const event = parseWsEvent(
    JSON.stringify({
      type: 'group.message.expired',
      data: { id: item.id, messageId: item.id, groupId: 'g' },
    }),
  );
  expect(event).not.toBeNull();
  await b.chat.handleEvent(event!);
  expect(b.remove).toHaveBeenCalledWith(item.id);
  await expect(b.decryptGroupMessage(item)).rejects.toMatchObject({ code: 'MESSAGE_GONE' });
  await a.chat.dispose();
  await b.chat.dispose();
});
