import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  addDevice,
  createApiClient,
  directMessage,
  envelope,
  groupMessage,
  registerActor,
  startTestServer,
  type ApiClient,
  type TestServer,
} from './test-helpers.js';

type Actor = Awaited<ReturnType<typeof registerActor>>;
let server: TestServer;
let alice: Actor, bob: Actor;
let now: number;
const direct = '/api/messages';

beforeEach(async () => {
  now = Date.now();
  server = await startTestServer({ clock: () => now, enableSweep: false });
  alice = await registerActor(server, 'alice');
  bob = await registerActor(server, 'bob', alice);
});
afterEach(async () => server.close());

async function post(client: ApiClient, route: string, body: unknown) {
  const res = await client.request('POST', route, body);
  expect(res.status, JSON.stringify(res.data)).toBe(201);
  return res.data as { message: { id: string } };
}

// 新设备使用独立客户端，不切换原发送或接收设备。
function anotherDevice(client: ApiClient, offset: number) {
  return addDevice(createApiClient(server.baseUrl, client.cookie), `device${offset}`, offset, 1);
}

const toBob = () => directMessage(alice.deviceId, bob.id, [envelope(bob.deviceId)]);

async function message(kind: string) {
  if (kind === 'direct') return { route: direct, payload: toBob() };
  const res = await alice.request('POST', '/api/groups', { name: '测试', memberIds: [bob.id] });
  expect(res.status).toBe(201);
  const { group } = res.data as { group: { id: string } };
  return { route: `/api/groups/${group.id}/messages`, payload: groupMessage(alice.deviceId) };
}

it.each(['direct', 'group'])('%s：拒绝缺失或非法的客户端消息键', async (kind) => {
  const { route, payload } = await message(kind);
  for (const clientMessageId of [undefined, 'invalid']) {
    expect((await alice.request('POST', route, { ...payload, clientMessageId })).status).toBe(400);
  }
});

it.each(['direct', 'group'])('%s：带附件重试返回同一消息，只推送一次', async (kind) => {
  const { route, payload } = await message(kind);
  const upload = await alice.request('POST', '/api/attachments', Buffer.from('blob'), {
    'content-type': 'application/octet-stream',
  });
  expect(upload.status).toBe(201);
  const body = { ...payload, attachmentIds: [(upload.data as { id: string }).id] };
  const ws = new WebSocket(server.wsUrl + '/ws', { headers: { cookie: bob.cookie! } });
  const events: string[] = [];
  ws.on('message', (raw) => events.push(JSON.parse(String(raw)).type));
  try {
    await once(ws, 'open');
    const first = await post(alice, route, body);
    const forged = await bob.request('POST', route, body, {
      'x-seplex-device-id': alice.deviceId,
    });
    expect(forged.status).toBe(403);
    if (kind === 'direct') await anotherDevice(bob, 5);
    expect(await post(alice, route, body)).toEqual(first);
    ws.ping();
    await once(ws, 'pong');
    const event = kind === 'group' ? 'group.message.new' : 'message.new';
    expect(events.filter((type) => type === event)).toHaveLength(1);
  } finally {
    ws.terminate();
  }
});

it('设备集合须覆盖对方与自己的其他设备；冲突后可用同一键重发，自聊排除当前设备', async () => {
  const other = await anotherDevice(alice, 5);
  const peer = await anotherDevice(bob, 7);
  const body = toBob();
  for (const ids of [
    [bob.deviceId, peer],
    [bob.deviceId, other],
    [bob.deviceId, peer, other, randomUUID()],
  ]) {
    const envelopes = ids.map((id) => envelope(id));
    expect(await alice.request('POST', direct, { ...body, envelopes })).toMatchObject({
      status: 409,
      data: { error: { code: 'VALIDATION_ERROR' } },
    });
  }
  const sent = await post(alice, direct, {
    ...body,
    envelopes: [envelope(bob.deviceId), envelope(peer), envelope(other)],
  });
  const self = { ...body, toUserId: alice.id, envelopes: [envelope(other)] };
  const saved = await post(alice, direct, self);
  expect(saved.message.id).not.toBe(sent.message.id);
  const second = createApiClient(server.baseUrl, alice.cookie, other);
  const synced = await post(second, direct, {
    ...self,
    senderDeviceId: other,
    envelopes: [envelope(alice.deviceId)],
  });
  expect(synced.message.id).not.toBe(saved.message.id);
});

it('阅后即焚不向自己的其他设备同步，普通消息允许跳过无剩余密钥的己方设备', async () => {
  const other = await anotherDevice(alice, 5);
  await post(alice, direct, { ...toBob(), burn: { mode: 'view_once' } });
  const claim = await alice.request('POST', '/api/devices/keys/claim', {
    userId: alice.id,
    deviceIds: [other],
  });
  expect(claim.status).toBe(200);
  await post(alice, direct, toBob());
});

it.each(['direct', 'group'])('%s：定时清理前重试过期消息不能恢复为活跃状态', async (kind) => {
  const { route, payload } = await message(kind);
  const body = { ...payload, retention: { mode: 'duration', seconds: 60 } };
  await post(alice, route, body);
  now += 60_000;
  expect(await alice.request('POST', route, body)).toMatchObject({
    status: 409,
    data: { error: { code: 'MESSAGE_GONE' } },
  });
});
