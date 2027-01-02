import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from './db.js';
import { createApiClient, startTestServer, type TestServer } from './test-helpers.js';

let server: TestServer;
let db: Db;
let userId: string;
let groupId: string;
let headers: Record<string, string>;
const now = Date.now();
const iso = (ms: number) => new Date(ms).toISOString();

beforeEach(async () => {
  server = await startTestServer({ enableSweep: false, clock: () => now });
  db = openDatabase(server.dataDir);
  const client = createApiClient(server.baseUrl);
  const setup = await client.request('POST', '/api/setup/admin', {
    username: 'alice', password: 'password1234',
  });
  userId = (setup.data as { user: { id: string } }).user.id;
  const group = await client.request('POST', '/api/groups', { name: '测试' });
  groupId = (group.data as { group: { id: string } }).group.id;
  headers = { cookie: client.cookie!, 'x-seplex-client': 'web', 'x-seplex-device-id': 'phone' };
  const device = db.prepare(`INSERT INTO devices(id,user_id,name,identity_key,created_at,last_seen_at)
    VALUES (?,?,?,'key',?,?)`);
  device.run('phone', userId, 'phone', iso(now), iso(now));
  device.run('pc', userId, 'pc', iso(now - 1), iso(now));
});

afterEach(async () => {
  vi.restoreAllMocks();
  db.close();
  await server.close();
});

it('用户列表批量读取设备，保留无设备用户及各自的设备顺序', async () => {
  const add = db.prepare(`INSERT INTO users(id,username,password_hash,role,created_at)
    VALUES (?,?,'hash','user',?)`);
  add.run('bob', 'bob', iso(now + 1));
  add.run('carol', 'carol', iso(now + 2));
  db.prepare(`INSERT INTO devices(id,user_id,name,identity_key,created_at,last_seen_at)
    VALUES ('tablet','bob','tablet','key',?,?)`).run(iso(now), iso(now));
  const reads = vi.spyOn(Object.getPrototypeOf(add), 'all');
  const res = await server.app.inject({ url: '/api/users', headers });
  expect(res.json().users).toMatchObject([
    { id: userId, devices: [{ id: 'pc' }, { id: 'phone' }] },
    { id: 'bob', devices: [{ id: 'tablet' }] },
    { id: 'carol', devices: [] },
  ]);
  expect(reads.mock.calls.length).toBeLessThanOrEqual(2);
});

function send(group: boolean, extra = {}) {
  return server.app.inject({
    method: 'POST', headers,
    url: group ? `/api/groups/${groupId}/messages` : '/api/messages',
    payload: {
      senderDeviceId: 'phone', burn: { mode: 'off' }, retention: { mode: 'forever' },
      ...(group ? { sessionId: 'session', ciphertext: 'c2VjcmV0' } : { toUserId: userId, envelopes: [] }),
      ...extra,
    },
  });
}

it.each([false, true])('发送不清扫无关消息，读取仍销毁过期消息 (group=%s)', async (group) => {
  db.prepare(`INSERT INTO messages(id,sender_id,sender_device_id,recipient_id,created_at,expires_at,retention_mode,burn_mode)
    VALUES ('old',?,'phone',?,?,?,'duration','off')`).run(userId, userId, iso(now - 1000), iso(now));
  const status = db.prepare("SELECT status FROM messages WHERE id='old'").pluck();
  expect((await send(group)).statusCode).toBe(201);
  expect(status.get()).toBe('active');
  const history = await server.app.inject({ url: `/api/conversations/${userId}/messages`, headers });
  expect(history.json().messages).toContainEqual(expect.objectContaining({ id: 'old', status: 'destroyed' }));
  expect(status.get()).toBe('destroyed');
});

it.each([false, true])('拒绝满 24 小时的孤儿附件并回滚，禁止跨会话引用 (group=%s)', async (group) => {
  const add = db.prepare('INSERT INTO attachments(id,owner_id,size,created_at) VALUES (?,?,1,?)');
  add.run('stale', userId, iso(now - 86_400_000));
  add.run('fresh', userId, iso(now - 86_400_000 + 1));
  expect((await send(group, { attachmentIds: ['fresh', 'stale'] })).statusCode).toBe(400);
  const sent = await send(group, { attachmentIds: ['fresh'] });
  expect(sent.statusCode).toBe(201);
  expect((await send(!group, { replyToId: sent.json().message.id })).statusCode).toBe(400);
});
