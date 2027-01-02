import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  groupMessage,
  registerActor,
  randomKeyB64,
  startTestServer,
  type ApiClient,
  type TestServer,
} from './test-helpers.js';

describe('群聊服务端', () => {
  let s: TestServer, now: number, url: string;
  type Actor = ApiClient & { id: string; deviceId: string };
  let a: Actor, b: Actor, c: Actor;
  async function call(
    client: ApiClient,
    method: string,
    route: string,
    status: number,
    body?: unknown,
    headers?: Record<string, string>,
  ) {
    const r = await client.request(method, route, body, headers);
    expect(r.status, `${method} ${route}`).toBe(status);
    return r.data as Record<string, unknown>;
  }
  const register = (username: string, admin?: Actor) => registerActor(s, username, admin);
  beforeEach(async () => {
    now = Date.now();
    s = await startTestServer({
      clock: () => now,
      enableSweep: false,
      overrides: { maxGroupMembers: 3, burnGraceSeconds: 1 },
    });
    a = await register('alice');
    b = await register('bob', a);
    c = await register('carol', a);
    const { group } = await call(a, 'POST', '/api/groups', 201, {
      name: '测试',
      memberIds: [a.id, b.id, b.id],
    });
    url = '/api/groups/' + (group as { id: string }).id;
  });
  afterEach(async () => s.close());
  const blob = (id: string) => fs.existsSync(path.join(s.dataDir, 'blobs', id));
  const upload = async () =>
    (
      await call(a, 'POST', '/api/attachments', 201, Buffer.from('blob'), {
        'content-type': 'application/octet-stream',
      })
    ).id as string;
  const payload = () => groupMessage(a.deviceId);
  async function send(extra: Record<string, unknown> = {}) {
    const { message } = await call(a, 'POST', url + '/messages', 201, { ...payload(), ...extra });
    expect(message).not.toHaveProperty('ciphertext');
    return url + '/messages/' + (message as { id: string }).id;
  }
  async function listen(client: Actor) {
    const ws = new WebSocket(s.wsUrl + '/ws', { headers: { cookie: client.cookie! } });
    const events: Array<{ type: string; data: unknown }> = [];
    ws.on('message', (raw) => events.push(JSON.parse(String(raw))));
    await once(ws, 'open');
    return events;
  }
  it('成员去重、权限、人数限制、群主转移和删群清理', async () => {
    const events = await listen(b);
    expect(await call(a, 'GET', '/api/groups', 200)).toMatchObject({
      groups: [{ memberCount: 2, lastMessageAt: null }],
    });
    expect(await call(c, 'GET', '/api/groups', 200)).toEqual({ groups: [] });
    await call(c, 'GET', url, 404);
    await call(b, 'PATCH', url, 403, { name: '新' });
    await call(b, 'POST', url + '/members', 403, { userIds: [c.id] });
    await call(b, 'DELETE', url + '/members/' + a.id, 403);
    await call(a, 'POST', '/api/groups', 400, { name: '群', memberIds: ['missing'] });
    await call(a, 'PATCH', url, 200, { name: '改名' });
    expect(await call(a, 'POST', url + '/members', 200, { userIds: [c.id, b.id] })).toMatchObject({
      group: { members: [{ role: 'owner' }, { devices: [{ id: b.deviceId }] }, { userId: c.id }] },
    });
    const d = await register('dave', a);
    expect(await call(a, 'POST', url + '/members', 400, { userIds: [d.id] })).toMatchObject({
      error: { code: 'GROUP_LIMIT_EXCEEDED' },
    });
    const id = await upload();
    const msg = await send({ attachmentIds: [id] });
    expect(await call(a, 'DELETE', url + '/members/' + a.id, 200)).toMatchObject({
      group: { ownerId: b.id },
    });
    await call(a, 'DELETE', msg, 404);
    await call(a, 'GET', '/api/attachments/' + id, 404);
    await call(b, 'DELETE', url + '/members/' + c.id, 200);
    await call(b, 'DELETE', url + '/members/' + b.id, 204);
    expect(blob(id)).toBe(false);
    await vi.waitFor(() => expect(events.map((e) => e.type)).toContain('group.deleted'));
  });
  it('密钥按设备隔离、整批校验、幂等、移除后拒绝', async () => {
    const events = await listen(b);
    const keys = url + '/session-keys';
    const envelope = { recipientDeviceId: b.deviceId, olmType: 0, ciphertext: 'c2VjcmV0' };
    const body = { senderDeviceId: a.deviceId, sessionId: 's', envelopes: [envelope] };
    for (const recipientDeviceId of [a.deviceId, c.deviceId])
      await call(a, 'POST', keys, 400, {
        ...body,
        envelopes: [envelope, { ...envelope, recipientDeviceId }],
      });
    await call(a, 'POST', keys, 403, { ...body, senderDeviceId: b.deviceId });
    for (const stored of [1, 0]) expect(await call(a, 'POST', keys, 201, body)).toEqual({ stored });
    expect(await call(a, 'GET', keys, 200)).toEqual({ sessionKeys: [] });
    expect(await call(b, 'GET', keys, 200)).toMatchObject({
      sessionKeys: [{ ciphertext: envelope.ciphertext }],
    });
    await call(a, 'DELETE', url + '/members/' + b.id, 200);
    await call(b, 'GET', keys, 404);
    await vi.waitFor(() =>
      expect(events.map((e) => e.type).filter((t) => t.startsWith('group.'))).toEqual([
        'group.session_key',
        'group.updated',
      ]),
    );
    expect(JSON.stringify(events)).not.toContain(envelope.ciphertext);
  });
  it('消息策略和设备校验、历史分页、附件鉴权与撤回', async () => {
    const route = url + '/messages';
    await call(c, 'GET', route, 404);
    await call(c, 'POST', route, 404, payload());
    await call(b, 'GET', route, 403, undefined, { 'x-seplex-device-id': '' });
    await call(a, 'POST', route, 403, { ...payload(), senderDeviceId: b.deviceId });
    for (const bad of [
      { burn: { mode: 'seconds', seconds: 86401 } },
      { retention: { mode: 'duration', seconds: 315360001 } },
      { retention: { mode: 'at', at: new Date(now).toISOString() } },
      { ciphertext: '!' },
    ])
      await call(a, 'POST', route, 400, { ...payload(), ...bad });
    const id = await upload();
    const msg = await send({ attachmentIds: [id] });
    await call(a, 'POST', route, 400, { ...payload(), attachmentIds: [id] });
    await call(b, 'GET', '/api/attachments/' + id, 200);
    await call(c, 'GET', '/api/attachments/' + id, 404);
    now += 86400001;
    await send({ ciphertext: 'YQ==' });
    expect(await call(b, 'GET', route + '?limit=1', 200)).toMatchObject({
      messages: [{ ciphertext: 'YQ==' }],
    });
    expect(
      await call(b, 'GET', route + '?before=' + new Date(now).toISOString(), 200),
    ).toMatchObject({ messages: [{ ciphertext: 'c2VjcmV0', hasAttachments: true }] });
    expect(blob(id)).toBe(true);
    await call(b, 'DELETE', msg, 403);
    await call(a, 'DELETE', msg, 204);
    expect(blob(id)).toBe(false);
    await call(b, 'POST', msg + '/reveal', 409);
    expect(s.logs.join('')).not.toContain('c2VjcmV0');
  });
  it('准备不计时，同账号跨设备共享，个人销毁后不影响其他账号，退群清理最后一份', async () => {
    const id = await upload();
    const msg = await send({ burn: { mode: 'seconds', seconds: 5 }, attachmentIds: [id] });
    await call(c, 'POST', msg + '/prepare', 404);
    await call(a, 'POST', url + '/members', 200, { userIds: [c.id] });
    await call(c, 'POST', msg + '/prepare', 409);
    await call(c, 'GET', '/api/attachments/' + id, 404);
    const prepared = await call(b, 'POST', msg + '/prepare', 200);
    expect(prepared).toMatchObject({ ciphertext: 'c2VjcmV0', revealedAt: null, destroyAt: null });
    now += 10000;
    expect(await call(b, 'POST', msg + '/prepare', 200)).toEqual(prepared);
    await call(b, 'GET', '/api/attachments/' + id, 200);
    const first = await call(b, 'POST', msg + '/reveal', 200);
    const original = { 'x-seplex-device-id': b.deviceId };
    const { device } = await call(b, 'POST', '/api/devices', 201, {
      name: '另一设备',
      identityKey: randomKeyB64(22),
      oneTimeKeys: [{ keyId: '1', key: randomKeyB64(23) }],
    });
    b.deviceId = (device as { id: string }).id;
    now++;
    expect(await call(b, 'POST', msg + '/reveal', 200)).toEqual(first);
    await call(b, 'POST', msg + '/destroy', 204);
    await call(b, 'POST', msg + '/prepare', 409, undefined, original);
    await call(b, 'GET', '/api/attachments/' + id, 404);
    expect(await call(b, 'GET', url + '/messages', 200)).toMatchObject({
      messages: [{ status: 'destroyed', ciphertext: null, hasAttachments: false }],
    });
    expect(await call(a, 'GET', url + '/messages', 200)).toMatchObject({
      messages: [{ status: 'active', revealedAt: null, hasAttachments: true }],
    });
    await call(a, 'GET', '/api/attachments/' + id, 200);
    await call(a, 'DELETE', url + '/members/' + a.id, 200);
    expect(blob(id)).toBe(false);
  });
  it('账号独立计时和通知、幂等销毁、宽限/兜底/保留到期留痕', async () => {
    const events = await listen(b);
    const burn = { mode: 'view_once' };
    const id = await upload();
    const msg = await send({ burn, attachmentIds: [id] });
    expect(await call(b, 'GET', url + '/messages', 200)).toMatchObject({
      messages: [{ ciphertext: null }],
    });
    expect(await call(a, 'POST', msg + '/reveal', 200)).toMatchObject({ destroyAt: null });
    for (const who of [b, a]) await call(who, 'POST', msg + '/destroy', 204);
    expect(blob(id)).toBe(false);
    await call(b, 'POST', msg + '/reveal', 409);
    const expiredIds = [];
    for (const [extra, ms] of [
      [{ burn: { mode: 'seconds', seconds: 1 } }, 2000],
      [{ burn }, 1800000],
      [{ burn, retention: { mode: 'duration', seconds: 1 } }, 1000],
    ] as const) {
      const aid = await upload();
      const m = await send({ ...extra, attachmentIds: [aid] });
      if (ms === 1000) expiredIds.push(m.split('/').pop());
      const first = await call(a, 'POST', m + '/reveal', 200);
      if (ms === 2000) expect(first.destroyAt).toBe(new Date(now + 1000).toISOString());
      now += ms - 1;
      expect(await call(b, 'POST', m + '/reveal', 200)).not.toEqual(first);
      now++;
      expect(await call(a, 'POST', m + '/reveal', 409)).toMatchObject({
        error: { code: 'MESSAGE_GONE' },
      });
      if (ms !== 1000) {
        await call(a, 'GET', '/api/attachments/' + aid, 404);
        await call(b, 'GET', '/api/attachments/' + aid, 200);
        await call(b, 'POST', m + '/destroy', 204);
      }
      expect(blob(aid)).toBe(false);
    }
    await call(a, 'DELETE', await send(), 204);
    await vi.waitFor(() => expect(events.map((e) => e.type)).toContain('group.message.recalled'));
    expect(
      events
        .filter((e) => e.type === 'group.message.expired')
        .map((e) => (e.data as { messageId: string }).messageId)
        .sort(),
    ).toEqual(expiredIds.sort());
    expect(await call(b, 'GET', url + '/messages', 200)).toMatchObject({
      messages: [
        { status: 'recalled', ciphertext: null },
        { status: 'destroyed', expiresAt: expect.any(String), ciphertext: null },
        ...Array(3).fill({ status: 'destroyed', ciphertext: null }),
      ],
    });
    for (const [type, count] of Object.entries({ new: 5, revealed: 3, destroyed: 3 }))
      expect(events.filter((e) => e.type === 'group.message.' + type)).toHaveLength(count);
    expect(JSON.stringify(events)).not.toContain('c2VjcmV0');
  });

  it('群消息已查看人数去重统计、阅后即焚仅在 reveal 计入并推送 group.message.read', async () => {
    await call(a, 'POST', url + '/members', 200, { userIds: [c.id] });
    const eventsA = await listen(a);
    const normalUrl = await send();
    const normalId = normalUrl.split('/').pop()!;
    const burnUrl = await send({ burn: { mode: 'view_once' } });
    const burnId = burnUrl.split('/').pop()!;

    // 刚发送时仅发送者计 1 人
    expect(await call(a, 'GET', url + '/messages', 200)).toMatchObject({
      messages: [
        { id: burnId, readCount: 1 },
        { id: normalId, readCount: 1 },
      ],
    });

    // b 上报已读：普通消息变为 2，阅后即焚被批量接口忽略
    const r1 = await call(b, 'POST', url + '/read', 200, { messageIds: [normalId, burnId] });
    expect(r1).toEqual({ items: [{ id: normalId, messageId: normalId, readCount: 2 }] });
    // 重复上报幂等不重复计数
    expect(await call(b, 'POST', url + '/read', 200, { messageIds: [normalId] })).toEqual({
      items: [],
    });
    // c 上报已读：普通消息变为 3
    expect(await call(c, 'POST', url + '/read', 200, { messageIds: [normalId] })).toEqual({
      items: [{ id: normalId, messageId: normalId, readCount: 3 }],
    });
    // b 真正揭晓阅后即焚时计为 2
    await call(b, 'POST', burnUrl + '/reveal', 200);
    expect(await call(a, 'GET', url + '/messages', 200)).toMatchObject({
      messages: [
        { id: burnId, readCount: 2 },
        { id: normalId, readCount: 3 },
      ],
    });

    await vi.waitFor(() => {
      const readItems = eventsA
        .filter((e) => e.type === 'group.message.read')
        .flatMap(
          (e) =>
            (e.data as { items: Array<{ messageId: string; readCount: number }> }).items,
        );
      expect(readItems).toEqual(
        expect.arrayContaining([
          expect.objectContaining({ messageId: normalId, readCount: 2 }),
          expect.objectContaining({ messageId: normalId, readCount: 3 }),
          expect.objectContaining({ messageId: burnId, readCount: 2 }),
        ]),
      );
    });
  });

  it('群消息支持引用回复计数、编辑归档、仅管理员查看编辑历史与表情回应', async () => {
    const eventsA = await listen(a);
    const eventsB = await listen(b);
    const firstUrl = await send({ ciphertext: 'djE=' });
    const firstId = firstUrl.split('/').pop()!;

    // 引用回复增加原消息 replyCount
    const replyUrl = await send({ ciphertext: 'cmVwbHk=', replyToId: firstId });
    const replyId = replyUrl.split('/').pop()!;
    const list1 = (await call(a, 'GET', url + '/messages', 200)) as {
      messages: Array<{ id: string; replyToId: string | null; replyCount: number }>;
    };
    expect(list1.messages).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ id: firstId, replyCount: 1 }),
        expect.objectContaining({ id: replyId, replyToId: firstId }),
      ]),
    );

    // 仅发送者可编辑，编辑归档旧密文并推送 group.message.edited
    await call(b, 'PATCH', firstUrl, 403, {
      senderDeviceId: b.deviceId,
      sessionId: 'session',
      ciphertext: 'aGFjaw==',
    });
    const edited = await call(a, 'PATCH', firstUrl, 200, {
      senderDeviceId: a.deviceId,
      sessionId: 'session',
      ciphertext: 'djI=',
    });
    expect(edited).toMatchObject({ message: { id: firstId, editCount: 1 } });

    // 编辑历史仅管理员（a）可看，普通成员（b）返回 403
    await call(b, 'GET', firstUrl + '/edits', 403);
    const hist = await call(a, 'GET', firstUrl + '/edits', 200);
    expect(hist).toMatchObject({
      edits: [{ version: 1, ciphertext: 'djE=' }],
    });

    // 表情回应可切换并广播 group.message.reaction
    const reactOn = await call(b, 'POST', firstUrl + '/reactions', 200, { emoji: '❤️' });
    expect(reactOn).toEqual({
      active: true,
      reactions: [{ emoji: '❤️', count: 1, reacted: true }],
    });
    const reactOff = await call(b, 'POST', firstUrl + '/reactions', 200, { emoji: '❤️' });
    expect(reactOff).toEqual({ active: false, reactions: [] });

    await vi.waitFor(() => {
      expect(eventsB.some((e) => e.type === 'group.message.edited')).toBe(true);
      expect(eventsA.some((e) => e.type === 'group.message.reaction')).toBe(true);
    });
  });

  it('群简介、群未读计数、置顶消息与 group.typing 转发', async () => {
    const wsA = new WebSocket(s.wsUrl + '/ws', { headers: { cookie: a.cookie! } });
    const eventsA: Array<{ type: string; data: Record<string, unknown> }> = [];
    wsA.on('message', (raw) => eventsA.push(JSON.parse(String(raw))));
    await once(wsA, 'open');

    const wsB = new WebSocket(s.wsUrl + '/ws', { headers: { cookie: b.cookie! } });
    const eventsB: Array<{ type: string; data: Record<string, unknown> }> = [];
    wsB.on('message', (raw) => eventsB.push(JSON.parse(String(raw))));
    await once(wsB, 'open');

    // 更新群简介
    const updated = await call(a, 'PATCH', url, 200, { description: '核心研发讨论群' });
    expect(updated).toMatchObject({ group: { description: '核心研发讨论群' } });

    // 发送群消息 -> b 未读计数为 1 -> 置顶 -> 取消置顶
    const msgUrl = await send();
    const msgId = msgUrl.split('/').pop()!;
    const groupsForB = await call(b, 'GET', '/api/groups', 200);
    expect(groupsForB).toMatchObject({
      groups: [{ description: '核心研发讨论群', unreadCount: 1 }],
    });

    await call(a, 'POST', msgUrl + '/pin', 200);
    const pins = await call(b, 'GET', url + '/pins', 200);
    expect(pins).toMatchObject({ pins: [{ messageId: msgId }] });
    await call(b, 'DELETE', msgUrl + '/pin', 200);
    expect(await call(a, 'GET', url + '/pins', 200)).toEqual({ pins: [] });

    // group.typing 仅转发给群内其他成员
    const groupId = url.split('/').pop()!;
    wsB.send(JSON.stringify({ type: 'group.typing', data: { groupId } }));
    await vi.waitFor(() => {
      expect(
        eventsA.some(
          (e) =>
            e.type === 'group.typing' &&
            e.data.groupId === groupId &&
            e.data.fromUserId === b.id,
        ),
      ).toBe(true);
      expect(eventsB.some((e) => e.type === 'pin.updated')).toBe(true);
      expect(eventsB.some((e) => e.type === 'group.event')).toBe(true);
    });

    // 群已读成员名单、回应详情与群动态时间线
    await call(b, 'POST', url + '/read', 200, { messageIds: [msgId] });
    const readersRes = await call(a, 'GET', msgUrl + '/readers', 200);
    expect(readersRes).toMatchObject({
      readers: [{ userId: b.id, username: 'bob', readAt: expect.any(String) }],
    });

    await call(b, 'POST', msgUrl + '/reactions', 200, { emoji: '👍' });
    const reactDetailRes = await call(a, 'GET', msgUrl + '/reactions', 200);
    expect(reactDetailRes).toMatchObject({
      reactions: [{ emoji: '👍', users: [{ userId: b.id, username: 'bob' }] }],
    });

    const timelineRes = await call(a, 'GET', url + '/events', 200);
    const eventTypes = (timelineRes.events as Array<{ eventType: string }>).map((e) => e.eventType);
    expect(eventTypes).toEqual(
      expect.arrayContaining(['group_created', 'message_pinned', 'message_unpinned']),
    );

    wsA.close();
    wsB.close();
  });

  it('群管理员任命、全员禁言拦截普通成员与群动态事件', async () => {
    // 开启全员禁言 -> 普通成员 b 发言返回 403
    const muted = await call(a, 'PATCH', url, 200, { muteAll: true });
    expect(muted).toMatchObject({ group: { muteAll: true } });

    const blocked = await b.request('POST', url + '/messages', groupMessage(b.deviceId));
    expect(blocked.status).toBe(403);

    // 群主将 b 设为群管理员 -> b 获得发言与关闭禁言权限
    const promoted = await call(a, 'PATCH', `${url}/members/${b.id}/role`, 200, { role: 'admin' });
    expect(promoted).toMatchObject({
      group: {
        members: expect.arrayContaining([
          expect.objectContaining({ userId: b.id, role: 'admin' }),
        ]),
      },
    });

    const allowed = await b.request('POST', url + '/messages', groupMessage(b.deviceId));
    expect(allowed.status).toBe(201);

    // 群管理员 b 可关闭全员禁言
    const unmuted = await call(b, 'PATCH', url, 200, { muteAll: false });
    expect(unmuted).toMatchObject({ group: { muteAll: false } });

    // 群主取消 b 的群管理员身份
    const demoted = await call(a, 'PATCH', `${url}/members/${b.id}/role`, 200, { role: 'member' });
    expect(demoted).toMatchObject({
      group: {
        members: expect.arrayContaining([
          expect.objectContaining({ userId: b.id, role: 'member' }),
        ]),
      },
    });

    const timelineRes = await call(a, 'GET', url + '/events', 200);
    const eventTypes = (timelineRes.events as Array<{ eventType: string }>).map((e) => e.eventType);
    expect(eventTypes).toEqual(
      expect.arrayContaining(['group_mute_updated', 'member_role_updated']),
    );
  });

  it('群主主动转让、群邀请链接生成/加入/停用与静音发送标记', async () => {
    // 1. 生成群邀请链接，仅群主/群管可见 inviteCode，普通成员不可见
    const gen = await call(a, 'POST', url + '/invite-link', 200);
    const inviteCode = (gen as { inviteCode: string }).inviteCode;
    expect(inviteCode.length).toBeGreaterThanOrEqual(10);
    expect(await call(a, 'GET', url, 200)).toMatchObject({ group: { inviteCode } });
    expect(await call(b, 'GET', url, 200)).toMatchObject({ group: { inviteCode: null } });

    // 新成员通过邀请码自助加群
    const joined = await call(c, 'POST', '/api/groups/join-by-invite', 200, { code: inviteCode });
    expect(joined).toMatchObject({
      group: {
        members: expect.arrayContaining([expect.objectContaining({ userId: c.id, role: 'member' })]),
      },
    });

    // 停用邀请链接后不可再加入
    await call(a, 'DELETE', url + '/invite-link', 200);
    const invalidJoin = await c.request('POST', '/api/groups/join-by-invite', { code: inviteCode });
    expect(invalidJoin.status).toBe(404);

    // 2. 群主主动转让给 b -> b 成为 owner，原群主 a 降为 admin
    const transferred = await call(a, 'POST', url + '/transfer-owner', 200, { targetUserId: b.id });
    expect(transferred).toMatchObject({
      group: {
        ownerId: b.id,
        members: expect.arrayContaining([
          expect.objectContaining({ userId: b.id, role: 'owner' }),
          expect.objectContaining({ userId: a.id, role: 'admin' }),
        ]),
      },
    });

    // 3. 静音发送在 group.message.new 推送中携带 silent: true
    const wsC = new WebSocket(s.wsUrl + '/ws', { headers: { cookie: c.cookie! } });
    const eventsC: Array<{ type: string; data: Record<string, unknown> }> = [];
    wsC.on('message', (raw) => eventsC.push(JSON.parse(String(raw))));
    await once(wsC, 'open');

    await call(b, 'POST', url + '/messages', 201, {
      ...groupMessage(b.deviceId),
      silent: true,
    });
    await vi.waitFor(() => {
      expect(eventsC.some((e) => e.type === 'group.message.new' && e.data.silent === true)).toBe(
        true,
      );
    });
    wsC.close();

    const timelineRes = await call(b, 'GET', url + '/events', 200);
    const eventTypes = (timelineRes.events as Array<{ eventType: string }>).map((e) => e.eventType);
    expect(eventTypes).toContain('owner_transferred');
  });

  it('单人禁言生效与解除、群主留痕清理历史消息并广播事件', async () => {
    // 1. 群主禁言普通成员 b 10 分钟 -> b 发言被 403 拦截 -> 解除禁言后恢复发言
    const muted = await call(a, 'PATCH', `${url}/members/${b.id}/mute`, 200, {
      mode: 'duration',
      seconds: 600,
    });
    expect(muted).toMatchObject({
      group: {
        members: expect.arrayContaining([
          expect.objectContaining({ userId: b.id, mutedUntil: expect.any(String) }),
        ]),
      },
    });
    // 普通成员无法禁言他人
    expect(
      (await b.request('PATCH', `${url}/members/${a.id}/mute`, { mode: 'permanent' })).status,
    ).toBe(403);

    const blocked = await b.request('POST', url + '/messages', groupMessage(b.deviceId));
    expect(blocked.status).toBe(403);

    // 解除禁言后恢复 201
    const unmuted = await call(a, 'PATCH', `${url}/members/${b.id}/mute`, 200, { mode: 'off' });
    expect(unmuted).toMatchObject({
      group: {
        members: expect.arrayContaining([expect.objectContaining({ userId: b.id, mutedUntil: null })]),
      },
    });
    const m1 = await call(b, 'POST', url + '/messages', 201, groupMessage(b.deviceId));
    const m2 = await call(a, 'POST', url + '/messages', 201, payload());
    expect((m1 as { message: { id: string } }).message.id).toBeTruthy();
    expect((m2 as { message: { id: string } }).message.id).toBeTruthy();

    // 2. 普通成员调用留痕清理历史消息返回 403
    expect((await b.request('POST', url + '/clear-history', {})).status).toBe(403);

    // 3. 群主留痕清理全部历史消息 -> 保留墓碑、广播 group.history.cleared、写入系统留痕事件
    const wsB = new WebSocket(s.wsUrl + '/ws', { headers: { cookie: b.cookie! } });
    const eventsB: Array<{ type: string; data: Record<string, unknown> }> = [];
    wsB.on('message', (raw) => eventsB.push(JSON.parse(String(raw))));
    await once(wsB, 'open');

    const cleared = await call(a, 'POST', url + '/clear-history', 200, {});
    expect(cleared).toMatchObject({ clearedCount: 2, beforeAt: null });

    await vi.waitFor(() => {
      expect(
        eventsB.some((e) => e.type === 'group.history.cleared' && e.data.clearedCount === 2),
      ).toBe(true);
    });
    wsB.close();

    const list = (await call(a, 'GET', url + '/messages', 200)) as {
      messages: Array<{ status: string; ciphertext: string | null }>;
    };
    expect(list.messages).toHaveLength(2);
    expect(list.messages.every((m) => m.status === 'destroyed' && m.ciphertext === null)).toBe(true);

    const timelineRes = await call(a, 'GET', url + '/events', 200);
    const eventTypes = (timelineRes.events as Array<{ eventType: string }>).map((e) => e.eventType);
    expect(eventTypes).toEqual(expect.arrayContaining(['member_muted', 'group_history_cleared']));
  });

  it('群权限开关（@所有人限制、普通成员改群名/群简介）与群公告发布清空', async () => {
    // 默认状态：允许普通成员 @所有人（allowMemberMentionAll=true），普通成员不可修改群名称和群简介，无群公告
    const initial = (await call(a, 'GET', url, 200)) as {
      group: {
        allowMemberMentionAll: boolean;
        allowMemberEditName: boolean;
        allowMemberEditDescription: boolean;
        announcement: string | null;
      };
    };
    expect(initial.group).toMatchObject({
      allowMemberMentionAll: true,
      allowMemberEditName: false,
      allowMemberEditDescription: false,
      announcement: null,
    });

    // 默认下普通成员 b 不能改群名、群简介、群公告或群权限开关
    expect((await b.request('PATCH', url, { name: '偷改群名' })).status).toBe(403);
    expect((await b.request('PATCH', url, { description: '偷改简介' })).status).toBe(403);
    expect((await b.request('PATCH', url, { announcement: '偷发公告' })).status).toBe(403);
    expect((await b.request('PATCH', url, { allowMemberMentionAll: false })).status).toBe(403);

    // 群主调整权限：关闭普通成员 @所有人、允许普通成员改群名称与群简介
    const opened = await call(a, 'PATCH', url, 200, {
      allowMemberMentionAll: false,
      allowMemberEditName: true,
      allowMemberEditDescription: true,
    });
    expect(opened).toMatchObject({
      group: {
        allowMemberMentionAll: false,
        allowMemberEditName: true,
        allowMemberEditDescription: true,
      },
    });

    // 开启后普通成员 b 可改群名与群简介，但仍不能改公告或群权限开关
    const renamedByMember = await call(b, 'PATCH', url, 200, { name: '成员改的新群名' });
    expect(renamedByMember).toMatchObject({ group: { name: '成员改的新群名' } });
    const descByMember = await call(b, 'PATCH', url, 200, { description: '成员补充的群简介' });
    expect(descByMember).toMatchObject({ group: { description: '成员补充的群简介' } });
    expect(
      (await b.request('PATCH', url, { name: '合法', allowMemberMentionAll: true })).status,
    ).toBe(403);
    expect((await b.request('PATCH', url, { announcement: '仍不可发公告' })).status).toBe(403);

    // 群主发布群公告，校验内容、更新人与更新时间，再清空群公告
    const announced = (await call(a, 'PATCH', url, 200, {
      announcement: '今晚八点开会，请准时参加',
    })) as {
      group: {
        announcement: string | null;
        announcementUpdatedAt: string | null;
        announcementUpdatedBy: string | null;
      };
    };
    expect(announced.group.announcement).toBe('今晚八点开会，请准时参加');
    expect(announced.group.announcementUpdatedBy).toBe(a.id);
    expect(announced.group.announcementUpdatedAt).toBeTruthy();

    // 群列表接口同样返回最新群公告与群权限字段
    const listRes = (await call(b, 'GET', '/api/groups', 200)) as {
      groups: Array<Record<string, unknown>>;
    };
    expect(listRes.groups[0]).toMatchObject({
      announcement: '今晚八点开会，请准时参加',
      allowMemberMentionAll: false,
      allowMemberEditName: true,
      allowMemberEditDescription: true,
    });

    const clearedAnn = await call(a, 'PATCH', url, 200, { announcement: null });
    expect(clearedAnn).toMatchObject({
      group: {
        announcement: null,
        announcementUpdatedAt: null,
        announcementUpdatedBy: null,
      },
    });

    // 关闭普通成员改名/改简介开关后，b 再次尝试返回 403
    await call(a, 'PATCH', url, 200, {
      allowMemberEditName: false,
      allowMemberEditDescription: false,
    });
    expect((await b.request('PATCH', url, { name: '关了之后再改' })).status).toBe(403);
    expect((await b.request('PATCH', url, { description: '关了之后再改简介' })).status).toBe(403);

    const timelineRes = await call(a, 'GET', url + '/events', 200);
    const eventTypes = (timelineRes.events as Array<{ eventType: string }>).map((e) => e.eventType);
    expect(eventTypes).toEqual(
      expect.arrayContaining([
        'group_permissions_updated',
        'group_renamed',
        'group_description_updated',
        'group_announcement_updated',
      ]),
    );
  });
});
