import { randomUUID } from 'node:crypto';
import { once } from 'node:events';
import { afterEach, beforeEach, expect, it } from 'vitest';
import WebSocket from 'ws';
import {
  createApiClient,
  randomKeyB64,
  startTestServer,
  type ApiClient,
  type TestServer,
} from './test-helpers.js';

let server: TestServer;
let alice: ApiClient, bob: ApiClient;
let aliceId: string, bobId: string;
const direct = '/api/messages';
const policy = { burn: { mode: 'off' }, retention: { mode: 'forever' } };
const envelope = (recipientDeviceId: string) => ({
  recipientDeviceId,
  olmType: 0,
  ciphertext: 'c2VjcmV0',
});

async function post(client: ApiClient, route: string, body: unknown) {
  const res = await client.request('POST', route, body);
  expect(res.status, JSON.stringify(res.data)).toBe(201);
  return res.data as Record<string, { id: string; code: string }>;
}

async function addDevice(client: ApiClient, offset: number) {
  const { device } = await post(client, '/api/devices', {
    name: `device${offset}`,
    identityKey: randomKeyB64(offset),
    oneTimeKeys: [{ keyId: '1', key: randomKeyB64(offset + 1) }],
  });
  return device.id;
}

let now: number;
beforeEach(async () => {
  now = Date.now();
  server = await startTestServer({ clock: () => now, enableSweep: false });
  alice = createApiClient(server.baseUrl);
  bob = createApiClient(server.baseUrl);
  const password = 'password1234';
  aliceId = (await post(alice, '/api/setup/admin', { username: 'alice', password })).user.id;
  const inviteCode = (await post(alice, '/api/invites', {})).invite.code;
  bobId = (await post(bob, '/api/auth/register', { username: 'bob', password, inviteCode })).user
    .id;
  alice.deviceId = await addDevice(alice, 1);
  bob.deviceId = await addDevice(bob, 3);
});

afterEach(async () => server.close());

it.each(['direct', 'group'])('%s：带附件重试返回同一消息，只推送一次', async (kind) => {
  const group = kind === 'group';
  const route = group
    ? `/api/groups/${(await post(alice, '/api/groups', { name: '测试', memberIds: [bobId] })).group.id}/messages`
    : direct;
  const upload = await alice.request('POST', '/api/attachments', Buffer.from('blob'), {
    'content-type': 'application/octet-stream',
  });
  expect(upload.status).toBe(201);
  const payload = {
    ...policy,
    senderDeviceId: alice.deviceId,
    clientMessageId: randomUUID(),
    attachmentIds: [(upload.data as { id: string }).id],
    ...(group
      ? { sessionId: 'session', ciphertext: 'c2VjcmV0' }
      : { toUserId: bobId, envelopes: [envelope(bob.deviceId!)], validateDevices: true }),
  };
  const ws = new WebSocket(server.wsUrl + '/ws', { headers: { cookie: bob.cookie! } });
  const events: string[] = [];
  ws.on('message', (raw) => events.push(JSON.parse(String(raw)).type));
  try {
    await once(ws, 'open');
    const first = await post(alice, route, payload);
    const forged = await bob.request('POST', route, payload, {
      'x-seplex-device-id': alice.deviceId!,
    });
    expect(forged.status).toBe(403);
    if (!group) await addDevice(bob, 5);
    expect(await post(alice, route, payload)).toEqual(first);
    ws.ping();
    await once(ws, 'pong');
    expect(
      events.filter((type) => type === (group ? 'group.message.new' : 'message.new')),
    ).toHaveLength(1);
    expect(
      (await alice.request('POST', route, { ...payload, clientMessageId: 'invalid' })).status,
    ).toBe(400);
  } finally {
    ws.terminate();
  }
});

it('设备集合须覆盖对方与自己的其他设备；冲突后可用同一键重发，自聊排除当前设备', async () => {
  const other = await addDevice(alice, 5);
  const peer = await addDevice(bob, 7);
  const body = {
    ...policy,
    senderDeviceId: alice.deviceId,
    toUserId: bobId,
    validateDevices: true,
    clientMessageId: randomUUID(),
  };
  for (const ids of [
    [bob.deviceId!, peer],
    [bob.deviceId!, other],
    [bob.deviceId!, peer, randomUUID()],
  ]) {
    expect(
      await alice.request('POST', direct, { ...body, envelopes: ids.map(envelope) }),
    ).toMatchObject({
      status: 409,
      data: { error: { code: 'VALIDATION_ERROR' } },
    });
  }
  const sent = await post(alice, direct, {
    ...body,
    envelopes: [bob.deviceId!, peer, other].map(envelope),
  });
  const self = { ...body, toUserId: aliceId, envelopes: [envelope(other)] };
  const saved = await post(alice, direct, self);
  expect(saved.message.id).not.toBe(sent.message.id);
  const second = createApiClient(server.baseUrl, alice.cookie, other);
  const synced = await post(second, direct, {
    ...self,
    senderDeviceId: other,
    envelopes: [envelope(alice.deviceId!)],
  });
  expect(synced.message.id).not.toBe(saved.message.id);
});

it('阅后即焚不向自己的其他设备同步，普通消息允许跳过无剩余密钥的己方设备', async () => {
  const other = await addDevice(alice, 5);
  const body = {
    ...policy,
    senderDeviceId: alice.deviceId,
    toUserId: bobId,
    validateDevices: true,
    envelopes: [envelope(bob.deviceId!)],
  };
  await post(alice, direct, { ...body, burn: { mode: 'view_once' } });
  const claim = await alice.request('POST', '/api/devices/keys/claim', {
    userId: aliceId,
    deviceIds: [other],
  });
  expect(claim.status).toBe(200);
  await post(alice, direct, body);
});

it.each(['direct', 'group'])('%s：定时清理前重试过期消息不能恢复为活跃状态', async (kind) => {
  const group = kind === 'group';
  const route = group
    ? `/api/groups/${(await post(alice, '/api/groups', { name: '测试', memberIds: [bobId] })).group.id}/messages`
    : direct;
  const body = {
    ...policy,
    retention: { mode: 'duration', seconds: 60 },
    senderDeviceId: alice.deviceId,
    clientMessageId: randomUUID(),
    ...(group
      ? { sessionId: 'session', ciphertext: 'c2VjcmV0' }
      : { toUserId: bobId, envelopes: [envelope(bob.deviceId!)] }),
  };
  await post(alice, route, body);
  now += 60_000;
  expect(await alice.request('POST', route, body)).toMatchObject({
    status: 409,
    data: { error: { code: 'MESSAGE_GONE' } },
  });
});

it('旧客户端不传键时每次创建，允许部分信封', async () => {
  await addDevice(bob, 5);
  const payload = {
    ...policy,
    senderDeviceId: alice.deviceId,
    toUserId: bobId,
    envelopes: [envelope(bob.deviceId!)],
  };
  const first = await post(alice, direct, payload);
  expect((await post(alice, direct, payload)).message.id).not.toBe(first.message.id);
});
