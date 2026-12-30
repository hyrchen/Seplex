import fs from 'node:fs';
import path from 'node:path';
import { once } from 'node:events';
import WebSocket from 'ws';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { loadConfig } from './config.js';
import {
  createApiClient,
  randomKeyB64,
  startTestServer,
  type ApiClient,
  type TestServer,
} from './test-helpers.js';

it('群人数默认 50，仅接受正整数', () => {
  expect(loadConfig({}).maxGroupMembers).toBe(50);
  for (const n of ['0', '-1', '1.2', 'abc'])
    expect(() => loadConfig({ SEPRIL_MAX_GROUP_MEMBERS: n })).toThrow();
});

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
  async function register(username: string, admin?: Actor) {
    const client = createApiClient(s.baseUrl);
    const auth = admin
      ? {
          inviteCode: (
            (await call(admin, 'POST', '/api/invites', 201, {})).invite as { code: string }
          ).code,
        }
      : { token: s.stdoutLines[0]?.split(': ')[1] };
    const { user } = await call(
      client,
      'POST',
      admin ? '/api/auth/register' : '/api/setup/admin',
      201,
      { ...auth, username, password: 'password1234' },
    );
    const { device } = await call(client, 'POST', '/api/devices', 201, {
      name: username,
      identityKey: randomKeyB64(),
      oneTimeKeys: [{ keyId: '1', key: randomKeyB64(1) }],
    });
    return Object.assign(client, {
      id: (user as { id: string }).id,
      deviceId: (device as { id: string }).id,
    });
  }
  beforeEach(async () => {
    now = Date.now();
    s = await startTestServer({
      clock: () => now,
      enableSweep: false,
      env: { SEPRIL_MAX_GROUP_MEMBERS: '3', SEPRIL_BURN_GRACE_SECONDS: '1' },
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
  const payload = () => ({
    senderDeviceId: a.deviceId,
    sessionId: 'session',
    ciphertext: 'c2VjcmV0',
    burn: { mode: 'off' },
    retention: { mode: 'forever' },
  });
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
    await call(b, 'GET', route, 403, undefined, { 'x-sepril-device-id': '' });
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
  it('共享查看时间、幂等销毁、宽限/兜底/保留到期硬删除和群通知', async () => {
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
    // 已手动销毁的占位行也会在 1800 秒后硬删除。
    const expiredIds = [msg.split('/').pop()];
    for (const [extra, ms] of [
      [{ burn: { mode: 'seconds', seconds: 1 } }, 2000],
      [{ burn }, 1800000],
      [{ burn, retention: { mode: 'duration', seconds: 1 } }, 1000],
    ] as const) {
      const aid = await upload();
      const m = await send({ ...extra, attachmentIds: [aid] });
      expiredIds.push(m.split('/').pop());
      const first = await call(a, 'POST', m + '/reveal', 200);
      if (ms === 2000) expect(first.destroyAt).toBe(new Date(now + 1000).toISOString());
      now += ms - 1;
      expect(await call(b, 'POST', m + '/reveal', 200)).toEqual(first);
      now++;
      expect(await call(a, 'POST', m + '/reveal', 409)).toMatchObject({
        error: { code: 'MESSAGE_GONE' },
      });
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
    for (const [type, count] of Object.entries({ new: 5, revealed: 4, destroyed: 1 }))
      expect(events.filter((e) => e.type === 'group.message.' + type)).toHaveLength(count);
    expect(JSON.stringify(events)).not.toContain('c2VjcmV0');
  });
});
