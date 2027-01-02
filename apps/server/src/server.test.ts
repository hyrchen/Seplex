import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Database from 'better-sqlite3';
import WebSocket from 'ws';
import { afterAll, describe, expect, it } from 'vitest';
import {
  ADMIN, BOB, addDevice, createApiClient, directMessage, envelope, groupMessage,
  makeUser, randomKeyB64, setupAdmin, startTestServer, type TestServer,
} from './test-helpers.js';

const ALICE = { username: 'alice_01', password: 'AlicePass1234!' };

const openServers: TestServer[] = [];
async function tracked(opts: Parameters<typeof startTestServer>[0] = {}) {
  const s = await startTestServer(opts);
  openServers.push(s);
  return s;
}

afterAll(async () => {
  for (const s of openServers.splice(0).reverse()) await s.close();
});

function connectWs(wsUrl: string, cookie?: string, extraPath = ''): Promise<WebSocket> {
  return new Promise((resolve, reject) => {
    const ws = new WebSocket(`${wsUrl}/ws${extraPath}`, cookie ? { headers: { cookie } } : {});
    ws.once('open', () => resolve(ws));
    ws.once('error', reject);
    ws.once('unexpected-response', (_req, res) => reject(new Error(`HTTP ${res.statusCode}`)));
  });
}

function waitForEvent(
  ws: WebSocket,
  type: string,
  timeoutMs = 3000,
): Promise<Record<string, unknown>> {
  return new Promise((resolve, reject) => {
    const timer = setTimeout(() => reject(new Error(`等待 WS 事件超时: ${type}`)), timeoutMs);
    const onMsg = (raw: WebSocket.RawData) => {
      const parsed = JSON.parse(String(raw)) as { type: string; data: Record<string, unknown> };
      if (parsed.type === type) {
        clearTimeout(timer);
        ws.off('message', onMsg);
        resolve(parsed.data);
      }
    };
    ws.on('message', onMsg);
  });
}

describe('配置与 HTTP 启动', () => {
  it('HTTP /healthz 正常且安全头齐全', async () => {
    const s = await tracked();
    const res = await fetch(`${s.baseUrl}/healthz`);
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({ status: 'ok' });
    expect(res.headers.get('content-security-policy')).toContain(
      "script-src 'self' 'wasm-unsafe-eval'",
    );
    expect(res.headers.get('x-content-type-options')).toBe('nosniff');
    expect(res.headers.get('x-frame-options')).toBe('DENY');
    expect(res.headers.get('referrer-policy')).toBe('no-referrer');
    expect(res.headers.get('permissions-policy')).toContain('camera=()');
    expect(res.headers.get('strict-transport-security')).toBe(
      'max-age=63072000; includeSubDomains',
    );
    expect(fs.existsSync(path.join(s.dataDir, 'certs'))).toBe(false);
  });

  it('静态资源目录提供 SPA fallback，且不吞掉未知 /api', async () => {
    const webDir = fs.mkdtempSync(path.join(os.tmpdir(), 'seplex-web-'));
    fs.writeFileSync(path.join(webDir, 'index.html'), '<html>seplex-spa</html>');
    fs.writeFileSync(path.join(webDir, 'asset-abc123.js'), 'console.log(1)');
    const s = await tracked({ overrides: { webDir } });
    const idx = await fetch(`${s.baseUrl}/`);
    expect(idx.status).toBe(200);
    expect(idx.headers.get('cache-control')).toContain('no-cache');
    const deep = await fetch(`${s.baseUrl}/chat/abc`);
    expect(await deep.text()).toContain('seplex-spa');
    const asset = await fetch(`${s.baseUrl}/asset-abc123.js`);
    expect(asset.headers.get('cache-control')).toContain('max-age=31536000');
    const notFoundApi = await fetch(`${s.baseUrl}/api/nope`);
    expect(notFoundApi.status).toBe(404);
    expect((await notFoundApi.json()).error.code).toBe('NOT_FOUND');
    fs.rmSync(webDir, { recursive: true, force: true });
  });
});

describe('Bootstrap、认证、邀请与安全基线', () => {
  it('初始化状态与标题持久化，公开注册默认关闭且仅管理员可切换', async () => {
    const s = await tracked();
    const admin = createApiClient(s.baseUrl);
    const guest = createApiClient(s.baseUrl);
    const status = '/api/setup/status';
    const settings = '/api/settings/registration';
    expect((await guest.request('GET', status)).data).toEqual({
      needsSetup: true,
      title: 'Seplex',
      publicRegistration: false,
      allowMemberPrivateChat: true,
      allowMemberAdminChat: true,
      allowGroupCreate: true,
    });
    expect(
      (await admin.request('POST', '/api/setup/admin', { ...ADMIN, title: '  ' })).status,
    ).toBe(400);
    expect(
      (await admin.request('POST', '/api/setup/admin', { ...ADMIN, title: ' 小组 ' })).status,
    ).toBe(201);
    expect((await guest.request('POST', '/api/auth/register', ALICE)).status).toBe(400);
    expect((await admin.request('PUT', settings, { publicRegistration: true })).status).toBe(200);
    expect((await guest.request('POST', '/api/auth/register', ALICE)).data).toMatchObject({
      user: { role: 'user' },
    });
    expect((await guest.request('PUT', settings, { publicRegistration: false })).status).toBe(403);
    await s.app.close();
    const restarted = await tracked({ dataDir: s.dataDir });
    const client = createApiClient(restarted.baseUrl, admin.cookie);
    expect((await client.request('GET', status)).data).toEqual({
      needsSetup: false,
      title: '小组',
      publicRegistration: true,
      allowMemberPrivateChat: true,
      allowMemberAdminChat: true,
      allowGroupCreate: true,
    });
    expect((await client.request('PUT', settings, { publicRegistration: false })).status).toBe(200);
    expect((await client.request('POST', '/api/auth/register', BOB)).status).toBe(400);
  });

  it('多次邀请原子扣减，重名回滚，部分使用后可撤销', async () => {
    const s = await tracked();
    const { client } = await setupAdmin(s);
    const create = async () => {
      const result = await client.request('POST', '/api/invites', {
        maxUses: 2,
        expiresInSeconds: 3600,
      });
      expect(result.data).toMatchObject({ invite: { maxUses: 2, usedCount: 0, remainingUses: 2 } });
      return (result.data as { invite: { id: string; code: string } }).invite;
    };
    const register = async (inviteCode: string, username: string) =>
      (
        await createApiClient(s.baseUrl).request('POST', '/api/auth/register', {
          ...ALICE,
          inviteCode,
          username,
        })
      ).status;
    expect((await client.request('POST', '/api/invites', { maxUses: 0 })).status).toBe(400);
    const first = await create();
    expect(await register(first.code, ADMIN.username)).toBe(409);
    expect(
      (await Promise.all(['one', 'two', 'three'].map((name) => register(first.code, name)))).sort(),
    ).toEqual([201, 201, 400]);
    const second = await create();
    expect(await register(second.code, 'four')).toBe(201);
    expect((await client.request('GET', '/api/invites')).data).toMatchObject({
      invites: expect.arrayContaining([
        expect.objectContaining({ id: first.id, remainingUses: 0, usedCount: 2 }),
        expect.objectContaining({ id: second.id, remainingUses: 1, usedCount: 1 }),
      ]),
    });
    expect((await client.request('POST', `/api/invites/${second.id}/revoke`)).status).toBe(200);
    expect(await register(second.code, 'five')).toBe(400);
  });

  it('无需初始化凭证即可创建首个管理员，二次 setup 返回 409，且不生成凭证文件', async () => {
    const s = await tracked();
    expect(fs.existsSync(path.join(s.dataDir, 'setup-token.txt'))).toBe(false);
    const anon = createApiClient(s.baseUrl);

    const ok = await anon.request('POST', '/api/setup/admin', ADMIN);
    expect(ok.status).toBe(201);
    expect((ok.data as { user: { role: string } }).user.role).toBe('admin');
    expect(anon.cookie).toContain('seplex_session=');

    const again = await anon.request('POST', '/api/setup/admin', ADMIN);
    expect(again.status).toBe(409);
    expect((again.data as { error: { code: string } }).error.code).toBe('SETUP_COMPLETED');
  });

  it('邀请创建/查询 revokedAt/注册单次失效/过期/吊销/重名/并发原子消费', async () => {
    const s = await tracked();
    const { client: admin } = await setupAdmin(s);

    // 非管理员建邀请 403
    const { client: ordinary, inviteCode: inv1 } = await makeUser(s, admin, ALICE);
    const forbidden = await ordinary.request('POST', '/api/invites', {});
    expect(forbidden.status).toBe(403);

    // 单次使用
    const dup = await createApiClient(s.baseUrl).request('POST', '/api/auth/register', {
      ...BOB,
      inviteCode: inv1,
    });
    expect(dup.status).toBe(400);
    expect((dup.data as { error: { code: string } }).error.code).toBe('INVITE_INVALID');

    // 并发消费同一邀请：只允许一个 201
    const inv2 = (await admin.request('POST', '/api/invites', {})).data as {
      invite: { code: string; id: string };
    };
    const tries = await Promise.all([
      createApiClient(s.baseUrl).request('POST', '/api/auth/register', {
        username: 'race_a',
        password: BOB.password,
        inviteCode: inv2.invite.code,
      }),
      createApiClient(s.baseUrl).request('POST', '/api/auth/register', {
        username: 'race_b',
        password: BOB.password,
        inviteCode: inv2.invite.code,
      }),
    ]);
    expect(tries.filter((r) => r.status === 201)).toHaveLength(1);

    // 重名：409 且不消费邀请
    const inv3 = (await admin.request('POST', '/api/invites', {})).data as {
      invite: { code: string; id: string };
    };
    const nameTaken = await createApiClient(s.baseUrl).request('POST', '/api/auth/register', {
      username: ALICE.username,
      password: BOB.password,
      inviteCode: inv3.invite.code,
    });
    expect(nameTaken.status).toBe(409);
    expect((nameTaken.data as { error: { code: string } }).error.code).toBe('USERNAME_TAKEN');

    // 吊销
    const revoke = await admin.request('POST', `/api/invites/${inv3.invite.id}/revoke`);
    expect(revoke.status).toBe(200);
    expect((revoke.data as { invite: { revokedAt: string | null } }).invite.revokedAt).toBeTruthy();
    const list = (await admin.request('GET', '/api/invites')).data as {
      invites: Array<{ id: string; revokedAt: string | null }>;
    };
    expect(list.invites.find((i) => i.id === inv3.invite.id)?.revokedAt).toBeTruthy();
    const afterRevoke = await createApiClient(s.baseUrl).request('POST', '/api/auth/register', {
      username: 'after_revoke',
      password: BOB.password,
      inviteCode: inv3.invite.code,
    });
    expect(afterRevoke.status).toBe(400);

    // 吊销后可物理删除
    expect((await admin.request('DELETE', `/api/invites/${inv3.invite.id}`)).status).toBe(204);
    const listAfterDel = (await admin.request('GET', '/api/invites')).data as {
      invites: Array<{ id: string }>;
    };
    expect(listAfterDel.invites.find((i) => i.id === inv3.invite.id)).toBeUndefined();

    // 过期（注入时钟向后推进）
    let now = Date.now();
    const sClock = await tracked({ clock: () => now });
    const { client: adminC } = await setupAdmin(sClock);
    const shortInv = (await adminC.request('POST', '/api/invites', { expiresInSeconds: 10 }))
      .data as {
      invite: { code: string };
    };
    now += 11_000;
    const expired = await createApiClient(sClock.baseUrl).request('POST', '/api/auth/register', {
      username: 'too_late',
      password: BOB.password,
      inviteCode: shortInv.invite.code,
    });
    expect(expired.status).toBe(400);
  });

  it('发卡卡密格式、批量生成、吊销后删除、批量清理与高频核销分页查询', async () => {
    let now = Date.parse('2027-01-03T00:00:00.000Z');
    const s = await tracked({ clock: () => now });
    const { client: admin } = await setupAdmin(s);

    // 1. 批量生成卡密 + 备注 + 参数边界校验
    expect((await admin.request('POST', '/api/invites', { count: 0 })).status).toBe(400);
    expect((await admin.request('POST', '/api/invites', { count: 51 })).status).toBe(400);
    const batchRes = await admin.request('POST', '/api/invites', {
      count: 3,
      maxUses: 1,
      expiresInSeconds: 60,
      note: '测试发卡批次',
    });
    expect(batchRes.status).toBe(201);
    const batchData = batchRes.data as {
      invite: { id: string; code: string; note: string | null };
      invites: Array<{ id: string; code: string; note: string | null }>;
    };
    expect(batchData.invites).toHaveLength(3);
    expect(batchData.invite.id).toBe(batchData.invites[0]!.id);
    for (const card of batchData.invites) {
      expect(card.code).toMatch(/^SPX-[A-HJ-NP-Z2-9]{4}(-[A-HJ-NP-Z2-9]{4}){3}$/);
      expect(card.note).toBe('测试发卡批次');
    }

    // 2. 有效卡密不能直接删除，必须先吊销再删除
    const activeCard = batchData.invites[0]!;
    const delActive = await admin.request('DELETE', `/api/invites/${activeCard.id}`);
    expect(delActive.status).toBe(409);
    expect((delActive.data as { error: { code: string } }).error.code).toBe('INVITE_ACTIVE');
    expect((await admin.request('POST', `/api/invites/${activeCard.id}/revoke`)).status).toBe(200);
    expect((await admin.request('DELETE', `/api/invites/${activeCard.id}`)).status).toBe(204);

    // 3. 多人核销流水：按时间倒序分页 + 用户名检索 + 删除账号保留审计行
    const multiRes = await admin.request('POST', '/api/invites', {
      maxUses: 100,
      expiresInSeconds: 3600,
      note: '高频渠道码',
    });
    const multi = (multiRes.data as { invite: { id: string; code: string } }).invite;
    const usernames = ['member_a', 'member_b', 'member_c', 'member_d', 'special_e'];
    const registeredIds: string[] = [];
    for (const username of usernames) {
      now += 60_000;
      const reg = await createApiClient(s.baseUrl).request('POST', '/api/auth/register', {
        username,
        password: BOB.password,
        inviteCode: multi.code,
      });
      expect(reg.status).toBe(201);
      registeredIds.push((reg.data as { user: { id: string } }).user.id);
    }

    // 列表返回最新使用者用户名与备注
    const invList = (await admin.request('GET', '/api/invites')).data as {
      invites: Array<{ id: string; note: string | null; usedByUsername: string | null; usedCount: number }>;
    };
    expect(invList.invites.find((i) => i.id === multi.id)).toMatchObject({
      note: '高频渠道码',
      usedCount: 5,
      usedByUsername: 'special_e',
    });

    // 分页读取核销明细（倒序 + 原始序号）
    const page1 = (
      await admin.request('GET', `/api/invites/${multi.id}/usages?limit=2&offset=0`)
    ).data as {
      total: number;
      firstUsedAt: string;
      lastUsedAt: string;
      usages: Array<{ seq: number; username: string | null; usedAt: string }>;
    };
    expect(page1.total).toBe(5);
    expect(page1.firstUsedAt).toBe('2027-01-03T00:01:00.000Z');
    expect(page1.lastUsedAt).toBe('2027-01-03T00:05:00.000Z');
    expect(page1.usages.map((u) => [u.seq, u.username])).toEqual([
      [5, 'special_e'],
      [4, 'member_d'],
    ]);

    const page2 = (
      await admin.request('GET', `/api/invites/${multi.id}/usages?limit=2&offset=2`)
    ).data as typeof page1;
    expect(page2.usages.map((u) => [u.seq, u.username])).toEqual([
      [3, 'member_c'],
      [2, 'member_b'],
    ]);

    // 按关键字筛选核销记录仍保留真实序号
    const filtered = (
      await admin.request('GET', `/api/invites/${multi.id}/usages?q=special`)
    ).data as typeof page1;
    expect(filtered.total).toBe(1);
    expect(filtered.usages[0]).toMatchObject({ seq: 5, username: 'special_e' });

    // 删除已注册成员后，核销流水仍保留且 user_id/username 置空
    expect((await admin.request('DELETE', `/api/admin/users/${registeredIds[0]}`)).status).toBe(204);
    const lastPage = (
      await admin.request('GET', `/api/invites/${multi.id}/usages?limit=2&offset=4`)
    ).data as typeof page1;
    expect(lastPage.usages[0]).toMatchObject({ seq: 1, username: null });

    // 4. 批量清理：仅清理已吊销 vs 清理全部已失效（含过期、已用完、已吊销），不影响有效卡密
    const card3 = batchData.invites[2]!;
    // batchData.invites[1] 已自然过期（now 已前进 5 分钟 > 60s），card3 手动吊销
    expect((await admin.request('POST', `/api/invites/${card3.id}/revoke`)).status).toBe(200);
    const cleanRevoked = await admin.request('POST', '/api/invites/cleanup', { scope: 'revoked' });
    expect(cleanRevoked.status).toBe(200);
    expect(cleanRevoked.data).toEqual({ deletedCount: 1 });

    const cleanInactive = await admin.request('POST', '/api/invites/cleanup', {
      scope: 'inactive',
    });
    expect(cleanInactive.status).toBe(200);
    expect(cleanInactive.data).toEqual({ deletedCount: 1 });

    // 有效中的 multi 卡密依然保留，已注册用户不受任何卡密删除影响
    const remaining = (await admin.request('GET', '/api/invites')).data as {
      invites: Array<{ id: string }>;
    };
    expect(remaining.invites.map((i) => i.id)).toEqual([multi.id]);
    const loginCheck = await createApiClient(s.baseUrl).request('POST', '/api/auth/login', {
      username: 'special_e',
      password: BOB.password,
    });
    expect(loginCheck.status).toBe(200);
  });

  it('登录/me/logout、错误密码 401、缺少 x-seplex-client 403、限流 429、未登录 401', async () => {
    const s = await tracked();
    const { client: admin } = await setupAdmin(s);
    const anon = createApiClient(s.baseUrl);
    expect((await anon.request('GET', '/api/auth/me')).status).toBe(401);
    expect((await anon.request('GET', '/api/users')).status).toBe(401);
    expect((await anon.request('GET', '/api/conversations')).status).toBe(401);

    const badLogin = await anon.request('POST', '/api/auth/login', {
      ...ADMIN,
      password: 'WrongPassword99',
    });
    expect(badLogin.status).toBe(401);
    expect((badLogin.data as { error: { code: string } }).error.code).toBe('INVALID_CREDENTIALS');

    const noCsrf = await fetch(`${s.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json' },
      body: JSON.stringify(ADMIN),
    });
    expect(noCsrf.status).toBe(403);
    expect((await noCsrf.json()).error.code).toBe('CSRF_REJECTED');

    const me = await admin.request('GET', '/api/auth/me');
    expect(me.status).toBe(200);
    const logout = await admin.request('POST', '/api/auth/logout');
    expect(logout.status).toBe(204);

    // 限流：严格阈值设为 2，第三次登录触发 429
    const sLimit = await tracked({ overrides: { rateLimitStrict: 2 } });
    const limClient = createApiClient(sLimit.baseUrl);
    for (let i = 0; i < 2; i++) {
      await limClient.request('POST', '/api/auth/login', { ...ADMIN, password: 'WrongPassword99' });
    }
    const limited = await limClient.request('POST', '/api/auth/login', {
      ...ADMIN,
      password: 'WrongPassword99',
    });
    expect(limited.status).toBe(429);
    expect((limited.data as { error: { code: string } }).error.code).toBe('RATE_LIMITED');
  });
});

describe('设备密钥与归属', () => {
  it('设备创建/列表/OTPK 领取归属与补足上限/删除权限', async () => {
    const s = await tracked();
    const { client: admin, adminId } = await setupAdmin(s);
    const { client: alice } = await makeUser(s, admin, ALICE);
    const devA1 = await addDevice(alice, 'alice-laptop', 10);
    const devA2 = await addDevice(alice, 'alice-phone', 30);
    const devAdmin = await addDevice(admin, 'admin-laptop', 50);

    // OTPK 领取：必须携带自己的设备 ID
    const noHeader = await alice.request(
      'POST',
      '/api/devices/keys/claim',
      { userId: adminId, deviceIds: [devAdmin] },
      { 'x-seplex-device-id': '' },
    );
    expect(noHeader.status).toBe(403);

    const claim = await alice.request('POST', '/api/devices/keys/claim', {
      userId: adminId,
      deviceIds: [devAdmin],
    });
    expect(claim.status).toBe(200);
    const claimed = (
      claim.data as { devices: Array<{ id: string; oneTimeKey: { keyId: string } | null }> }
    ).devices;
    expect(claimed[0]?.id).toBe(devAdmin);
    expect(claimed[0]?.oneTimeKey).not.toBeNull();
    const more = await Promise.all(
      [1, 2].map(() =>
        alice.request('POST', '/api/devices/keys/claim', {
          userId: adminId,
          deviceIds: [devAdmin],
        }),
      ),
    );
    const keys = more.map(
      (r) =>
        (r.data as typeof claim.data & { devices: typeof claimed }).devices[0]?.oneTimeKey?.keyId,
    );
    expect(keys.filter(Boolean)).toHaveLength(1);
    expect(keys).not.toContain(claimed[0]?.oneTimeKey?.keyId);

    // 其他用户尝试给自己的不属于他的设备补 key → 404
    const other = await alice.request('POST', `/api/devices/${devA2}/one-time-keys`, {
      oneTimeKeys: [{ keyId: 'x1', key: randomKeyB64(90) }],
    });
    expect(other.status).toBe(200); // devA2 也属于 alice

    const { client: bob } = await makeUser(s, admin, BOB);
    expect((await bob.request('DELETE', `/api/devices/${devA2}`)).status).toBe(404);
    expect(
      (
        await bob.request('POST', `/api/devices/${devA2}/one-time-keys`, {
          oneTimeKeys: [{ keyId: 'z', key: randomKeyB64(5) }],
        })
      ).status,
    ).toBe(404);

    // 补足上限：未领取池最多 100
    const fillKeys = Array.from({ length: 100 }, (_, i) => ({
      keyId: `fill-${i}`,
      key: randomKeyB64(i),
    }));
    const fill = await alice.request('POST', `/api/devices/${devA2}/one-time-keys`, {
      oneTimeKeys: fillKeys,
    });
    expect(fill.status).toBe(200);
    expect((fill.data as { count: number }).count).toBeLessThanOrEqual(100);

    const users = await bob.request('GET', '/api/users');
    expect(users.status).toBe(200);
    expect(JSON.stringify(users.data)).not.toContain('password_hash');
    expect((await alice.request('DELETE', `/api/devices/${devA2}`)).status).toBe(204);
    expect(devA2).not.toBe(devA1);
  });
});

describe('消息、阅后即焚、过期清扫与附件', () => {
  it('普通消息信封隔离、阅后即焚 reveal→destroy、撤回、级联删除附件与广播', async () => {
    const s = await tracked();
    const { client: admin } = await setupAdmin(s);
    const { client: alice, userId: aliceId } = await makeUser(s, admin, ALICE);
    const { client: bob, userId: bobId } = await makeUser(s, admin, BOB);
    const devA = await addDevice(alice, 'alice-dev', 10);
    const devB = await addDevice(bob, 'bob-dev', 20);

    // 第三方 Carol 不可读消息与附件
    const { client: carol } = await makeUser(s, admin, {
      username: 'carol_01',
      password: 'CarolPass123!',
    });
    const devC = await addDevice(carol, 'carol-dev', 60);

    const cipherText = Buffer.from('super-secret-ciphertext-001').toString('base64');
    const body = directMessage(devA, bobId, [envelope(devB, cipherText)]);
    const invalidHeader = await alice.request('POST', '/api/messages', body, {
      'x-seplex-device-id': '',
    });
    expect(invalidHeader.status).toBe(403);
    const msgRes = await alice.request('POST', '/api/messages', body);
    expect(msgRes.status).toBe(201);
    const msgId = (msgRes.data as { message: { id: string } }).message.id;

    // 历史：收件设备 devB 可取 envelope；另一设备或方向 out 不可见密文
    bob.deviceId = devB;
    expect(s.logs.join('')).not.toContain(cipherText);
    for (const client of [alice, bob]) {
      expect((await client.request('GET', '/api/conversations')).data).toMatchObject({
        conversations: [{ peer: { id: client === bob ? aliceId : bobId } }],
      });
    }
    const bobHist = await bob.request('GET', `/api/conversations/${aliceId}/messages`);
    const bItem = (
      bobHist.data as { messages: Array<{ id: string; envelope: unknown; recipientId: string }> }
    ).messages.find((m) => m.id === msgId);
    expect(bItem?.recipientId).toBe(bobId);
    expect(bItem?.envelope).toBeTruthy();

    const aliceHist = await alice.request('GET', `/api/conversations/${bobId}/messages`);
    expect(aliceHist.data).toMatchObject({
      messages: [{ id: msgId, direction: 'out', envelope: null }],
    });

    // Carol 无法看到 alice/bob 会话内容
    const carolHist = await carol.request('GET', `/api/conversations/${aliceId}/messages`);
    expect((carolHist.data as { messages: unknown[] }).messages).toHaveLength(0);
    expect(carol.deviceId ?? devC).toBeTruthy();

    // 上传附件并绑定阅后即焚消息
    const payload = Buffer.from('encrypted-blob-bytes-123456');
    const up = await alice.request('POST', '/api/attachments', payload, {
      'content-type': 'application/octet-stream',
    });
    expect(up.status).toBe(201);
    const attId = (up.data as { id: string }).id;
    expect(fs.existsSync(path.join(s.dataDir, 'blobs', attId))).toBe(true);

    // 未绑定孤儿附件第三方 404，所有者 200
    expect((await bob.request('GET', `/api/attachments/${attId}`)).status).toBe(404);
    expect((await alice.request('GET', `/api/attachments/${attId}`)).status).toBe(200);

    // 0 字节 400、超限 413
    const empty = await alice.request('POST', '/api/attachments', new Uint8Array(0), {
      'content-type': 'application/octet-stream',
    });
    expect(empty.status).toBe(400);
    const sSmall = await tracked({ overrides: { maxUploadMb: 1 / (1024 * 1024) } }); // 1 字节上限
    const { client: adminS } = await setupAdmin(sSmall);
    await addDevice(adminS, 'admin-dev', 70);
    const tooBig = await adminS.request('POST', '/api/attachments', Buffer.from('ab'), {
      'content-type': 'application/octet-stream',
    });
    expect(tooBig.status).toBe(413);

    const burnCipher = Buffer.from('burn-cipher-secret-xyz').toString('base64');
    const burnRes = await alice.request('POST', '/api/messages', {
      ...directMessage(devA, bobId, [envelope(devB, burnCipher, 1)]),
      burn: { mode: 'view_once' },
      attachmentIds: [attId],
    });
    expect(burnRes.status).toBe(201);
    const burnId = (burnRes.data as { message: { id: string } }).message.id;

    // 阅后即焚历史不含密文，且 recipient 已绑定附件后不能重复绑定
    const hist = (await bob.request('GET', `/api/conversations/${aliceId}/messages`)).data as {
      messages: Array<{ id: string; envelope: unknown }>;
    };
    expect(hist.messages.find((m) => m.id === burnId)?.envelope).toBeNull();

    // 参与者现在可读附件；第三方仍 404
    expect((await bob.request('GET', `/api/attachments/${attId}`)).status).toBe(200);
    expect((await carol.request('GET', `/api/attachments/${attId}`)).status).toBe(404);

    // 两次发送后才加入的新设备没有历史信封，也不能操作旧的阅后即焚消息。
    const devB2 = await addDevice(bob, 'bob-dev2', 40);
    const bobHist2 = await bob.request('GET', `/api/conversations/${aliceId}/messages`);
    expect(
      (bobHist2.data as { messages: Array<{ id: string; envelope: unknown }> }).messages.find(
        (m) => m.id === msgId,
      )?.envelope,
    ).toBeNull();
    bob.deviceId = devB;

    // reveal：首次写入 revealedAt，重取保持首次值；非收件设备 403/404
    expect(
      (
        await bob.request('POST', `/api/messages/${burnId}/destroy`, undefined, {
          'x-seplex-device-id': devB2,
        })
      ).status,
    ).toBe(403);
    const prepare = `/api/messages/${burnId}/prepare`;
    expect((await alice.request('POST', prepare)).status).toBe(404);
    expect(
      (await bob.request('POST', prepare, undefined, { 'x-seplex-device-id': devB2 })).status,
    ).toBe(403);
    expect((await bob.request('POST', prepare)).data).toMatchObject({
      envelope: { ciphertext: burnCipher },
      revealedAt: null,
      destroyAt: null,
    });
    const rev1 = await bob.request('POST', `/api/messages/${burnId}/reveal`);
    expect(rev1.status).toBe(200);
    const revData1 = rev1.data as {
      envelope: { ciphertext: string };
      revealedAt: string;
      destroyAt: string | null;
    };
    expect(revData1.envelope.ciphertext).toBe(burnCipher);
    expect(revData1.destroyAt).toBeNull();
    const rev2 = await bob.request('POST', `/api/messages/${burnId}/reveal`);
    expect((rev2.data as { revealedAt: string }).revealedAt).toBe(revData1.revealedAt);
    expect((await alice.request('POST', `/api/messages/${burnId}/reveal`)).status).toBe(404);

    // destroy 删除密文与 blob 并广播
    const wsB = await connectWs(s.wsUrl, bob.cookie);
    const destroyNotice = waitForEvent(wsB, 'message.destroyed');
    expect((await bob.request('POST', `/api/messages/${burnId}/destroy`)).status).toBe(204);
    expect(await destroyNotice).toBeTruthy();
    wsB.close();
    expect(fs.existsSync(path.join(s.dataDir, 'blobs', attId))).toBe(false);
    expect((await bob.request('GET', `/api/attachments/${attId}`)).status).toBe(404);
    expect((await bob.request('POST', `/api/messages/${burnId}/reveal`)).status).toBe(409);
    // 幂等销毁
    expect((await bob.request('POST', `/api/messages/${burnId}/destroy`)).status).toBe(204);

    // 撤回：删除信封与附件并广播 recalled
    const up2 = (
      await alice.request('POST', '/api/attachments', Buffer.from('blob-2'), {
        'content-type': 'application/octet-stream',
      })
    ).data as { id: string };
    const m2 = (
      await alice.request('POST', '/api/messages', {
        ...directMessage(devA, bobId, [envelope(devB, cipherText), envelope(devB2)]),
        attachmentIds: [up2.id],
      })
    ).data as { message: { id: string } };
    expect((await bob.request('DELETE', `/api/messages/${m2.message.id}`)).status).toBe(404);
    const recipient = await connectWs(s.wsUrl, bob.cookie);
    const recalled = waitForEvent(recipient, 'message.recalled');
    expect((await alice.request('DELETE', `/api/messages/${m2.message.id}`)).status).toBe(204);
    expect((await recalled).id).toBe(m2.message.id);
    recipient.close();
    expect(fs.existsSync(path.join(s.dataDir, 'blobs', up2.id))).toBe(false);
    expect((await bob.request('GET', `/api/attachments/${up2.id}`)).status).toBe(404);
    expect((await bob.request('POST', prepare)).status).toBe(409);
    const history = await bob.request('GET', `/api/conversations/${aliceId}/messages`);
    expect(history.data).toMatchObject({
      messages: expect.arrayContaining([
        expect.objectContaining({ id: burnId, status: 'destroyed', envelope: null }),
        expect.objectContaining({ id: m2.message.id, status: 'recalled', envelope: null }),
      ]),
    });
  });

  it('保留期到期后定时清扫信封及附件，保留消息墓碑', async () => {
    let now = Date.now();
    const s = await tracked({ clock: () => now, overrides: { expirySweepMs: 25 } });
    const { client: admin } = await setupAdmin(s);
    const { client: alice, userId } = await makeUser(s, admin, ALICE);
    const senderDeviceId = await addDevice(admin, '电脑');
    const recipientDeviceId = await addDevice(alice, '手机', 30);
    const upload = async () =>
      (
        await admin.request('POST', '/api/attachments', Buffer.from('blob'), {
          'content-type': 'application/octet-stream',
        })
      ).data as { id: string };
    const bound = await upload(),
      orphan = await upload();
    const socket = await connectWs(s.wsUrl, alice.cookie);
    const sent = await admin.request('POST', '/api/messages', {
      ...directMessage(senderDeviceId, userId, [envelope(recipientDeviceId)]),
      retention: { mode: 'duration', seconds: 1 },
      attachmentIds: [bound.id],
    });
    expect(sent.status).toBe(201);
    const expired = waitForEvent(socket, 'message.expired');
    now += 86401000;
    expect((await expired).id).toBe((sent.data as { message: { id: string } }).message.id);
    socket.close();
    expect(fs.readdirSync(path.join(s.dataDir, 'blobs'))).toEqual([]);
    expect((await admin.request('GET', `/api/attachments/${orphan.id}`)).status).toBe(404);
    const db = new Database(path.join(s.dataDir, 'seplex.db'), { readonly: true });
    try {
      expect(db.prepare('SELECT status, expires_at FROM messages').all()).toEqual([
        { status: 'destroyed', expires_at: expect.any(String) },
      ]);
      for (const table of ['message_envelopes', 'message_attachments', 'attachments'])
        expect(db.prepare(`SELECT count(*) FROM ${table}`).pluck().get()).toBe(0);
      expect(db.prepare('SELECT password_hash FROM users LIMIT 1').pluck().get()).toMatch(
        /^\$argon2id\$v=19\$m=19456,t=2,p=1/,
      );
      expect(db.prepare('SELECT token_hash FROM sessions LIMIT 1').pluck().get()).toMatch(
        /^[a-f0-9]{64}$/,
      );
    } finally {
      db.close();
    }
  });

  it('计时和 view_once 兜底过期后留痕并广播 message.expired', async () => {
    let now = Date.now();
    const s = await tracked({
      clock: () => now,
      enableSweep: false,
      overrides: { burnGraceSeconds: 5 },
    });
    const { client: admin } = await setupAdmin(s);
    const { client: alice, userId: aliceId } = await makeUser(s, admin, ALICE);
    const { client: bob, userId: bobId } = await makeUser(s, admin, BOB);
    const devA = await addDevice(alice, 'dev-a', 11);
    const devB = await addDevice(bob, 'dev-b', 22);

    const wsB = await connectWs(s.wsUrl, bob.cookie);
    const expiredWait = waitForEvent(wsB, 'message.expired');

    const r1 = (
      await alice.request('POST', '/api/messages', {
        ...directMessage(devA, bobId, [envelope(devB)]),
        burn: { mode: 'seconds', seconds: 10 },
        retention: { mode: 'duration', seconds: 3600 },
      })
    ).data as { message: { id: string } };

    // view_once 已查看但客户端未 destroy：reveal + 1800s 后兜底清理
    const blob = (
      await alice.request('POST', '/api/attachments', Buffer.from('secret'), {
        'content-type': 'application/octet-stream',
      })
    ).data as { id: string };
    const r2 = (
      await alice.request('POST', '/api/messages', {
        attachmentIds: [blob.id],
        ...directMessage(devA, bobId, [envelope(devB)]),
        burn: { mode: 'view_once' },
      })
    ).data as { message: { id: string } };
    expect((await bob.request('POST', `/api/messages/${r2.message.id}/reveal`)).status).toBe(200);

    // seconds 模式：reveal 后 N + grace 过期（此处 N=10, grace=5）
    expect((await bob.request('POST', `/api/messages/${r1.message.id}/reveal`)).status).toBe(200);
    now += 16_000;
    await bob.request('GET', `/api/conversations/${aliceId}/messages`);
    const ev = await expiredWait;
    expect(ev.messageId === r1.message.id || ev.id === r1.message.id).toBe(true);

    // view_once 兜底：再过 1800s
    const fallback = waitForEvent(wsB, 'message.expired');
    now += 1784_000;
    await bob.request('GET', `/api/conversations/${aliceId}/messages`);
    expect((await fallback).id).toBe(r2.message.id);
    expect(fs.existsSync(path.join(s.dataDir, 'blobs', blob.id))).toBe(false);
    const remaining = (await bob.request('GET', `/api/conversations/${aliceId}/messages`)).data as {
      messages: unknown[];
    };
    expect(remaining.messages).toMatchObject([
      { id: r2.message.id, status: 'destroyed', envelope: null, hasAttachments: false },
      { id: r1.message.id, status: 'destroyed', envelope: null, expiresAt: expect.any(String) },
    ]);
    wsB.close();
    expect(s.logs.length).toBeGreaterThan(0);
  });

  it('私聊消息已查看人数初始为 1，对方查看后升至 2 并推送 message.read', async () => {
    const s = await tracked();
    const { client: admin } = await setupAdmin(s);
    const { client: alice, userId: aliceId } = await makeUser(s, admin, ALICE);
    const { client: bob, userId: bobId } = await makeUser(s, admin, BOB);
    const devA = await addDevice(alice, 'dev-a', 11);
    const devB = await addDevice(bob, 'dev-b', 22);

    const wsAlice = await connectWs(s.wsUrl, alice.cookie, `?deviceId=${devA}`);
    const sent = (
      await alice.request('POST', '/api/messages', directMessage(devA, bobId, [envelope(devB)]))
    ).data as { message: { id: string; readCount: number } };
    expect(sent.message.readCount).toBe(1);

    const burnSent = (
      await alice.request('POST', '/api/messages', {
        ...directMessage(devA, bobId, [envelope(devB)]),
        burn: { mode: 'view_once' },
      })
    ).data as { message: { id: string; readCount: number } };

    const readEvent = waitForEvent(wsAlice, 'message.read');
    const marked = await bob.request('POST', `/api/conversations/${aliceId}/read`, {
      messageIds: [sent.message.id, burnSent.message.id],
    });
    expect(marked.status).toBe(200);
    expect(marked.data).toEqual({
      items: [{ id: sent.message.id, messageId: sent.message.id, readCount: 2 }],
    });
    expect(await readEvent).toMatchObject({
      readerId: bobId,
      items: [{ id: sent.message.id, messageId: sent.message.id, readCount: 2 }],
    });

    // 阅后即焚在真正 reveal 后才更新 readCount 为 2
    const burnReadEvent = waitForEvent(wsAlice, 'message.read');
    expect((await bob.request('POST', `/api/messages/${burnSent.message.id}/reveal`)).status).toBe(
      200,
    );
    expect(await burnReadEvent).toMatchObject({
      readerId: bobId,
      items: [{ id: burnSent.message.id, messageId: burnSent.message.id, readCount: 2 }],
    });

    const list = (await alice.request('GET', `/api/conversations/${bobId}/messages`)).data as {
      messages: Array<{ id: string; readCount: number }>;
    };
    expect(list.messages).toMatchObject([
      { id: burnSent.message.id, readCount: 2 },
      { id: sent.message.id, readCount: 2 },
    ]);
    wsAlice.close();
  });
});

describe('WebSocket、权限、日志脱敏与持久化', () => {
  it('WS 握手鉴权、typing 转发、presence 与密钥变更广播、设备 lastSeenAt 更新', async () => {
    const s = await tracked();
    await expect(connectWs(s.wsUrl)).rejects.toThrow('401');
    await expect(connectWs(s.wsUrl, 'seplex_session=invalid-token')).rejects.toThrow('401');

    const { client: admin, adminId } = await setupAdmin(s);
    const { client: alice, userId: aliceId } = await makeUser(s, admin, ALICE);
    const devA = await addDevice(alice, 'dev-a', 11);
    const devB = await addDevice(admin, 'dev-b', 22);

    const wsAdmin = await connectWs(s.wsUrl, admin.cookie, `?deviceId=${devB}`);
    const newMsg = waitForEvent(wsAdmin, 'message.new');
    const keyChanged = waitForEvent(wsAdmin, 'device.key_changed');

    // 发送消息触发 message.new（不含密文）
    const cipher = Buffer.from('ws-cipher-payload').toString('base64');
    await alice.request('POST', '/api/messages', directMessage(devA, adminId, [envelope(devB, cipher)]));
    const nData = await newMsg;
    expect(nData.recipientId).toBe(adminId);
    expect(JSON.stringify(nData)).not.toContain('ws-cipher-payload');

    // 添加设备广播 device.key_changed
    await alice.request('POST', '/api/devices', {
      name: 'dev-a2',
      identityKey: randomKeyB64(80),
      oneTimeKeys: [{ keyId: 'a', key: randomKeyB64(81) }],
    });
    expect(((await keyChanged) as { reason: string }).reason).toBe('device_added');
    await new Promise((r) => setTimeout(r, 100));

    // typing 转发与 presence：验证新用户上线时其他在线客户端收到 presence 广播
    const presencePromise = waitForEvent(wsAdmin, 'presence');
    const wsAlice = await connectWs(s.wsUrl, alice.cookie, `?deviceId=${devA}`);
    expect(((await presencePromise) as { userId: string; online: boolean }).userId).toBe(aliceId);
    const typingPromise = waitForEvent(wsAdmin, 'typing');
    wsAlice.send(JSON.stringify({ type: 'typing', data: { toUserId: adminId } }));
    expect((await typingPromise).fromUserId).toBe(aliceId);

    const users = (await admin.request('GET', '/api/users')).data as {
      users: Array<{ id: string; devices: Array<{ id: string; lastSeenAt: string }> }>;
    };
    const aUser = users.users.find((u) => u.id === aliceId);
    expect(aUser?.devices.find((d) => d.id === devA)?.lastSeenAt).toBeTruthy();
    wsAlice.close();
    wsAdmin.close();
  });

  it('日志不含密码、密文与 Cookie 明文', async () => {
    const s = await tracked();
    await setupAdmin(s);
    const password = ADMIN.password;
    const cipher = Buffer.from('very-secret-olm-ciphertext').toString('base64');
    const client = createApiClient(s.baseUrl);
    await client.request('POST', '/api/auth/login', { username: ADMIN.username, password });
    await client.request('POST', '/api/invites', {});
    const allLogs = s.logs.join('');
    expect(allLogs).not.toContain(password);
    expect(allLogs).not.toContain(cipher);
    expect(allLogs).not.toContain('seplex_session');
    expect(allLogs).toContain('"method"');
    expect(allLogs).toContain('"statusCode"');
  });

  it('同一数据目录重启后用户、设备、消息与附件仍在，OTPK/会话摘要持久化', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seplex-persist-'));
    const s1 = await startTestServer({ dataDir: dir });
    const { client: admin } = await setupAdmin(s1);
    const { client: alice, userId: aliceId } = await makeUser(s1, admin, ALICE);
    const { client: bob, userId: bobId } = await makeUser(s1, admin, BOB);
    const devA = await addDevice(alice, 'dev-a', 12);
    const devB = await addDevice(bob, 'dev-b', 24);
    const cipher = Buffer.from('persist-cipher').toString('base64');
    const sent = await alice.request('POST', '/api/messages', directMessage(devA, bobId, [envelope(devB, cipher)]));
    expect(sent.status).toBe(201);
    await s1.app.close();

    const s2 = await startTestServer({ dataDir: dir });
    const login = await createApiClient(s2.baseUrl).request('POST', '/api/auth/login', ALICE);
    expect(login.status).toBe(200);
    const alice2 = createApiClient(s2.baseUrl, alice.cookie, devA);
    const bob2 = createApiClient(s2.baseUrl, bob.cookie, devB);
    const me = await alice2.request('GET', '/api/auth/me');
    expect(me.status).toBe(200);
    const hist = await bob2.request('GET', `/api/conversations/${aliceId}/messages`);
    expect((hist.data as { messages: unknown[] }).messages).toHaveLength(1);
    await s2.app.close();
    fs.rmSync(dir, { recursive: true, force: true });
  });

  it('支持个人昵称/简介、收藏夹自发消息、会话偏好/未读、自定义分组、置顶消息与在线列表', async () => {
    const s = await tracked();
    const { client: admin } = await setupAdmin(s);
    const { client: alice, userId: aliceId } = await makeUser(s, admin, ALICE);
    const { client: bob, userId: bobId } = await makeUser(s, admin, BOB);
    const devA = await addDevice(alice, 'dev-a', 11);
    const devB = await addDevice(bob, 'dev-b', 22);

    // 1. 个人昵称与简介
    const prof = await alice.request('PATCH', '/api/users/me/profile', {
      displayName: '爱丽丝',
      bio: '加密通讯测试员',
    });
    expect(prof.status).toBe(200);
    expect(prof.data).toMatchObject({
      user: { id: aliceId, displayName: '爱丽丝', bio: '加密通讯测试员' },
    });

    // 2. 收藏夹（单设备给自己发消息，允许 envelopes 为空）
    const savedMsg = await alice.request('POST', '/api/messages', directMessage(devA, aliceId, []));
    expect(savedMsg.status).toBe(201);

    // 3. 在线状态列表
    const wsBob = await connectWs(s.wsUrl, bob.cookie, `?deviceId=${devB}`);
    const pres = await alice.request('GET', '/api/presence');
    expect(pres.status).toBe(200);
    expect((pres.data as { onlineUserIds: string[] }).onlineUserIds).toContain(bobId);

    // 4. 发送私聊 -> 对方会话列表显示 unreadCount=1 -> 置顶/免打扰/手动未读 -> 置顶消息
    const dm = (
      await alice.request('POST', '/api/messages', directMessage(devA, bobId, [envelope(devB)]))
    ).data as { message: { id: string } };

    const convBefore = (await bob.request('GET', '/api/conversations')).data as {
      conversations: Array<{
        peer: { id: string; displayName: string | null; bio: string | null };
        unreadCount: number;
        pinnedAt: string | null;
        muted: boolean;
        manualUnread: boolean;
      }>;
    };
    expect(convBefore.conversations[0]).toMatchObject({
      peer: { id: aliceId, displayName: '爱丽丝', bio: '加密通讯测试员' },
      unreadCount: 1,
      pinnedAt: null,
      muted: false,
      manualUnread: false,
    });

    // 会话偏好：置顶 + 免打扰 + 手动未读
    expect(
      (
        await bob.request('PUT', `/api/rooms/${aliceId}/preference`, {
          pinned: true,
          muted: true,
          manualUnread: true,
        })
      ).status,
    ).toBe(200);
    const convPref = (await bob.request('GET', '/api/conversations')).data as {
      conversations: Array<{ pinnedAt: string | null; muted: boolean; manualUnread: boolean }>;
    };
    expect(convPref.conversations[0]).toMatchObject({
      pinnedAt: expect.any(String),
      muted: true,
      manualUnread: true,
    });

    // 5. 置顶消息与 pin.updated 推送
    const pinEv = waitForEvent(wsBob, 'pin.updated');
    expect((await alice.request('POST', `/api/messages/${dm.message.id}/pin`)).status).toBe(200);
    expect(await pinEv).toMatchObject({ messageId: dm.message.id, pinned: true });
    const pinsRes = await bob.request('GET', `/api/conversations/${aliceId}/pins`);
    expect(pinsRes.status).toBe(200);
    expect((pinsRes.data as { pins: Array<{ messageId: string }> }).pins).toMatchObject([
      { messageId: dm.message.id },
    ]);
    expect((await bob.request('DELETE', `/api/messages/${dm.message.id}/pin`)).status).toBe(200);
    expect(
      ((await bob.request('GET', `/api/conversations/${aliceId}/pins`)).data as { pins: unknown[] })
        .pins,
    ).toEqual([]);

    // 6. 自定义会话分组 CRUD
    const createdFolder = await bob.request('POST', '/api/folders', {
      name: '工作',
      roomKeys: [aliceId],
    });
    expect(createdFolder.status).toBe(201);
    const folderId = (createdFolder.data as { folder: { id: string } }).folder.id;
    expect(
      (await bob.request('PUT', `/api/folders/${folderId}`, { name: '核心项目', roomKeys: [aliceId] }))
        .status,
    ).toBe(200);
    const folderList = (await bob.request('GET', '/api/folders')).data as {
      folders: Array<{ id: string; name: string; roomKeys: string[] }>;
    };
    expect(folderList.folders).toMatchObject([
      { id: folderId, name: '核心项目', roomKeys: [aliceId] },
    ]);
    expect((await bob.request('DELETE', `/api/folders/${folderId}`)).status).toBe(204);
    expect(((await bob.request('GET', '/api/folders')).data as { folders: unknown[] }).folders).toEqual(
      [],
    );

    wsBob.close();
  });

  it('多端同账号私聊自同步信封、修改密码失效旧会话、管理员重置密码与回应详情', async () => {
    const s = await tracked();
    const { client: admin } = await setupAdmin(s);
    const { client: alice, userId: aliceId } = await makeUser(s, admin, ALICE);
    const { client: bob, userId: bobId } = await makeUser(s, admin, BOB);
    const devA1 = await addDevice(alice, 'dev-a1', 11);
    const devA2 = await addDevice(alice, 'dev-a2', 12);
    const devB = await addDevice(bob, 'dev-b', 22);

    // 1. Alice 从 devA1 给 Bob 发私聊，同时给自己的 devA2 封装同步信封
    const cipherB = randomKeyB64(31);
    const cipherA2 = randomKeyB64(32);
    const aliceDev1Client = createApiClient(s.baseUrl, alice.cookie, devA1);
    const sent = await aliceDev1Client.request('POST', '/api/messages',
      directMessage(devA1, bobId, [envelope(devB, cipherB), envelope(devA2, cipherA2)]),
    );
    expect(sent.status).toBe(201);
    const msgId = (sent.data as { message: { id: string } }).message.id;

    // Alice 的第二台设备 devA2 拉取与 Bob 的历史时，能够拿到 direction='out' 且附带给 devA2 的信封
    const aliceDev2Client = createApiClient(s.baseUrl, alice.cookie, devA2);
    const histA2 = await aliceDev2Client.request('GET', `/api/conversations/${bobId}/messages`);
    expect(histA2.status).toBe(200);
    expect(histA2.data).toMatchObject({
      messages: [{ id: msgId, direction: 'out', envelope: { olmType: 0, ciphertext: cipherA2 } }],
    });

    // 2. 私聊表情回应详情
    expect((await bob.request('POST', `/api/messages/${msgId}/reactions`, { emoji: '🔥' })).status).toBe(200);
    const reactDetails = await alice.request('GET', `/api/messages/${msgId}/reactions`);
    expect(reactDetails.status).toBe(200);
    expect(reactDetails.data).toMatchObject({
      reactions: [{ emoji: '🔥', users: [{ userId: bobId, username: BOB.username }] }],
    });

    // 3. Alice 在另一会话登录，然后用原会话修改密码 -> 旧会话立即失效，新密码可登录
    const aliceOtherSession = createApiClient(s.baseUrl);
    expect((await aliceOtherSession.request('POST', '/api/auth/login', ALICE)).status).toBe(200);
    expect(
      (
        await alice.request('POST', '/api/users/me/password', {
          currentPassword: 'wrong-password-123',
          newPassword: 'NewAlicePass123!',
        })
      ).status,
    ).toBe(400);
    expect(
      (
        await alice.request('POST', '/api/users/me/password', {
          currentPassword: ALICE.password,
          newPassword: 'NewAlicePass123!',
        })
      ).status,
    ).toBe(200);
    expect((await alice.request('GET', '/api/auth/me')).status).toBe(200);
    expect((await aliceOtherSession.request('GET', '/api/auth/me')).status).toBe(401);

    // 4. 管理员重置 Bob 密码 -> Bob 旧会话失效，新密码可登录
    expect(
      (
        await admin.request('POST', `/api/admin/users/${bobId}/reset-password`, {
          newPassword: 'ResetBobPass123!',
        })
      ).status,
    ).toBe(200);
    expect((await bob.request('GET', '/api/auth/me')).status).toBe(401);
    const bobRelogin = createApiClient(s.baseUrl);
    expect(
      (
        await bobRelogin.request('POST', '/api/auth/login', {
          username: BOB.username,
          password: 'ResetBobPass123!',
        })
      ).status,
    ).toBe(200);
    expect(aliceId).toBeTruthy();
  });

  it('WS ping/pong 心跳、Permissions-Policy 麦克风放行、归档会话与设备重命名/一键注销其他设备', async () => {
    const s = await tracked();
    const { client: admin } = await setupAdmin(s);
    const { client: alice } = await makeUser(s, admin, ALICE);
    const { client: bob, userId: bobId } = await makeUser(s, admin, BOB);
    const devA1 = await addDevice(alice, 'Alice Laptop', 41);
    const devA2 = await addDevice(alice, 'Alice Phone', 42);
    const devB = await addDevice(bob, 'Bob Desktop', 43);

    // 1. Permissions-Policy 放行同源麦克风以支持语音录制
    const health = await fetch(s.baseUrl + '/healthz');
    expect(health.headers.get('permissions-policy')).toContain('microphone=(self)');

    // 2. WebSocket ping -> pong 心跳响应
    const ws = new WebSocket(`${s.wsUrl}/ws?deviceId=${encodeURIComponent(devA1)}`, {
      headers: { cookie: alice.cookie! },
    });
    await new Promise<void>((resolve, reject) => {
      ws.once('open', () => resolve());
      ws.once('error', reject);
    });
    const pongPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('pong timeout')), 3000);
      ws.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type?: string };
        if (msg.type === 'pong') {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    ws.send(JSON.stringify({ type: 'ping', data: {} }));
    await pongPromise;
    ws.close();

    // 3. 会话归档与取消归档
    const aliceDev1 = createApiClient(s.baseUrl, alice.cookie, devA1);
    const wsBob = new WebSocket(`${s.wsUrl}/ws?deviceId=${encodeURIComponent(devB)}`, {
      headers: { cookie: bob.cookie! },
    });
    await new Promise<void>((resolve, reject) => {
      wsBob.once('open', () => resolve());
      wsBob.once('error', reject);
    });
    const silentEventPromise = new Promise<void>((resolve, reject) => {
      const timer = setTimeout(() => reject(new Error('silent message timeout')), 3000);
      wsBob.on('message', (raw) => {
        const msg = JSON.parse(String(raw)) as { type?: string; data?: { silent?: boolean } };
        if (msg.type === 'message.new' && msg.data?.silent === true) {
          clearTimeout(timer);
          resolve();
        }
      });
    });
    expect(
      (
        await aliceDev1.request('POST', '/api/messages', {
          ...directMessage(devA1, bobId, [envelope(devB), envelope(devA2)]),
          silent: true,
        })
      ).status,
    ).toBe(201);
    await silentEventPromise;
    wsBob.close();

    const archOn = await alice.request('PUT', `/api/rooms/${bobId}/preference`, { archived: true });
    expect(archOn.status).toBe(200);
    expect(archOn.data).toMatchObject({ preference: { archived: true } });
    const convs = await alice.request('GET', '/api/conversations');
    expect(convs.data).toMatchObject({
      conversations: [expect.objectContaining({ peer: expect.objectContaining({ id: bobId }), archived: true })],
    });

    // 4. 设备重命名与注销所有其他设备
    const renamed = await aliceDev1.request('PATCH', `/api/devices/${devA1}`, {
      name: 'Workstation Pro',
    });
    expect(renamed.status).toBe(200);
    expect(renamed.data).toMatchObject({ device: { id: devA1, name: 'Workstation Pro' } });

    const aliceOtherSession = createApiClient(s.baseUrl);
    expect((await aliceOtherSession.request('POST', '/api/auth/login', ALICE)).status).toBe(200);

    const revoked = await aliceDev1.request('DELETE', '/api/devices/others');
    expect(revoked.status).toBe(200);
    expect(revoked.data).toEqual({ removedCount: 1 });

    const remaining = await aliceDev1.request('GET', '/api/devices');
    expect(remaining.data).toMatchObject({
      devices: [{ id: devA1, name: 'Workstation Pro' }],
    });
    expect((await aliceOtherSession.request('GET', '/api/auth/me')).status).toBe(401);
    expect(devA2).toBeTruthy();
  });

  it('自定义分组排序、Web Push 公钥与订阅接口及后台管理员留痕清理群历史', async () => {
    const s = await tracked();
    const { client: admin } = await setupAdmin(s);
    const { client: alice, userId: aliceId } = await makeUser(s, admin, ALICE);
    const devA = await addDevice(alice, 'Alice Desk', 51);
    const devAdmin = await addDevice(admin, 'Admin Desk', 52);

    // 1. 自定义分组排序持久化
    const f1 = (await alice.request('POST', '/api/folders', { name: '分组A', roomKeys: [] })).data as {
      folder: { id: string };
    };
    const f2 = (await alice.request('POST', '/api/folders', { name: '分组B', roomKeys: [] })).data as {
      folder: { id: string };
    };
    const reordered = await alice.request('PUT', '/api/folders/order', {
      folderIds: [f2.folder.id, f1.folder.id],
    });
    expect(reordered.status).toBe(200);
    expect(
      (reordered.data as { folders: Array<{ id: string }> }).folders.map((f) => f.id),
    ).toEqual([f2.folder.id, f1.folder.id]);

    // 2. Web Push 公钥 + 订阅/退订
    const pub = await alice.request('GET', '/api/push/public-key');
    expect(pub.status).toBe(200);
    expect(typeof (pub.data as { publicKey: string }).publicKey).toBe('string');

    const subEndpoint = 'https://push.example/device-1';
    const subRes = await alice.request('POST', '/api/push/subscribe', {
      endpoint: subEndpoint,
      keys: {
        p256dh: Buffer.concat([Buffer.from([0x04]), Buffer.alloc(64, 7)]).toString('base64url'),
        auth: Buffer.alloc(16, 9).toString('base64url'),
      },
    });
    expect(subRes.status).toBe(200);
    expect(
      (await alice.request('DELETE', '/api/push/subscribe', { endpoint: subEndpoint })).status,
    ).toBe(204);

    // 3. 后台管理员对任意群执行留痕清理历史消息
    const grp = (
      await alice.request('POST', '/api/groups', { name: '合规审计群', memberIds: [] })
    ).data as { group: { id: string } };
    expect(
      (
        await alice.request('POST', `/api/groups/${grp.group.id}/messages`, groupMessage(devA))
      ).status,
    ).toBe(201);

    const adminClear = await admin.request('POST', `/api/admin/groups/${grp.group.id}/clear-history`, {});
    expect(adminClear.status).toBe(200);
    expect(adminClear.data).toMatchObject({ clearedCount: 1, beforeAt: null });

    const msgs = (await alice.request('GET', `/api/groups/${grp.group.id}/messages`)).data as {
      messages: Array<{ status: string; ciphertext: string | null }>;
    };
    expect(msgs.messages).toMatchObject([{ status: 'destroyed', ciphertext: null }]);
    const evs = (await alice.request('GET', `/api/groups/${grp.group.id}/events`)).data as {
      events: Array<{ eventType: string }>;
    };
    expect(evs.events.map((e) => e.eventType)).toContain('group_history_cleared');
    expect(aliceId).toBeTruthy();
    expect(devAdmin).toBeTruthy();
  });
});
