import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import {
  ADMIN, BOB, addDevice, createApiClient, directMessage, envelope, groupMessage,
  makeUser, setupAdmin, startTestServer, type TestServer,
} from './test-helpers.js';
import { compareSemver, determineUpdateStatus, normalizeDisplayVersion } from './about.js';

describe('管理员概览与服务器文件', () => {
  let s: TestServer;
  afterEach(async () => s.close());

  async function setup() {
    s = await startTestServer();
    const { client: admin } = await setupAdmin(s);
    const { client: bob } = await makeUser(s, admin, BOB);
    await addDevice(admin, 'admin-device', 0, 1);
    return { admin, bob };
  }

  it('仅管理员可以访问概览和文件元数据，概览反映账号、附件与系统文件', async () => {
    const { admin, bob } = await setup();
    const guest = createApiClient(s.baseUrl);
    expect((await guest.request('GET', '/api/admin/overview')).status).toBe(401);
    expect((await guest.request('GET', '/api/admin/files')).status).toBe(401);
    expect((await bob.request('GET', '/api/admin/overview')).status).toBe(403);
    expect((await bob.request('GET', '/api/admin/files')).status).toBe(403);

    const upload = await admin.request('POST', '/api/attachments', Buffer.from('hello'), {
      'content-type': 'application/octet-stream',
    });
    expect(upload.status).toBe(201);
    const res = await admin.request('GET', '/api/admin/overview');
    expect(res.status).toBe(200);
    const data = res.data as {
      generatedAt: string;
      system: { title: string; publicRegistration: boolean };
      counts: Record<string, unknown>;
      storage: {
        totalBytes: number;
        blobsBytes: number;
        blobFiles: number;
        attachmentCount: number;
        missingFiles: number;
        orphanFiles: number;
        systemFiles: Array<{ key: string; name: string; size: number; exists: boolean }>;
      };
    };
    expect(Date.parse(data.generatedAt)).not.toBeNaN();
    expect(data.system).toEqual({ title: 'Seplex', publicRegistration: false });
    expect(data.counts).toMatchObject({
      users: 2,
      admins: 1,
      devices: 1,
      groups: 0,
      messages: { private: 0, group: 0, active: 0 },
      invitesActive: 0,
      attachments: 1,
    });
    expect(data.storage).toMatchObject({
      blobsBytes: 5,
      blobFiles: 1,
      attachmentCount: 1,
      missingFiles: 0,
      orphanFiles: 0,
    });
    expect(data.storage.totalBytes).toBeGreaterThanOrEqual(
      data.storage.blobsBytes + data.storage.systemFiles.reduce((sum, file) => sum + file.size, 0),
    );
    expect(data.storage.systemFiles).toEqual(
      expect.arrayContaining([
        expect.objectContaining({ key: 'database', name: 'seplex.db', exists: true }),
        expect.objectContaining({ key: 'wal', name: 'seplex.db-wal' }),
        expect.objectContaining({ key: 'shm', name: 'seplex.db-shm' }),
      ]),
    );
  });

  it('文件列表展示归属、孤立与缺失状态，并支持分页和参数校验', async () => {
    const { admin } = await setup();
    const upload = await admin.request('POST', '/api/attachments', Buffer.from('abcdef'), {
      'content-type': 'application/octet-stream',
    });
    const id = (upload.data as { id: string }).id;
    let list = (await admin.request('GET', '/api/admin/files')).data as {
      files: Array<Record<string, unknown>>;
      total: number;
      limit: number;
      offset: number;
    };
    expect(list).toMatchObject({ total: 1, limit: 50, offset: 0 });
    expect(list.files[0]).toMatchObject({
      id,
      ownerId: expect.any(String),
      ownerName: ADMIN.username,
      size: 6,
      recordedSize: 6,
      actualSize: 6,
      scope: 'unlinked',
      messageId: null,
      groupId: null,
      groupName: null,
      status: 'ok',
    });

    const created = await admin.request('POST', '/api/groups', { name: 'Storage QA' });
    expect(created.status).toBe(201);
    const groupId = (created.data as { group: { id: string } }).group.id;
    const sent = await admin.request('POST', `/api/groups/${groupId}/messages`, {
      ...groupMessage(admin.deviceId!),
      attachmentIds: [id],
    });
    expect(sent.status).toBe(201);
    list = (await admin.request('GET', '/api/admin/files')).data as typeof list;
    expect(list.files[0]).toMatchObject({
      id,
      scope: 'group',
      messageId: expect.any(String),
      groupId,
      groupName: 'Storage QA',
      status: 'ok',
    });

    fs.writeFileSync(path.join(s.dataDir, 'blobs', 'orphan-file'), 'xyz');
    fs.rmSync(path.join(s.dataDir, 'blobs', id));
    const overview = (await admin.request('GET', '/api/admin/overview')).data as {
      storage: { blobFiles: number; blobsBytes: number; missingFiles: number; orphanFiles: number };
    };
    expect(overview.storage).toMatchObject({
      blobFiles: 1,
      blobsBytes: 3,
      missingFiles: 1,
      orphanFiles: 1,
    });

    const page = await admin.request('GET', '/api/admin/files?limit=1&offset=0');
    expect(page.status).toBe(200);
    expect(page.data).toMatchObject({ total: 2, limit: 1, offset: 0 });
    expect((page.data as { files: unknown[] }).files).toHaveLength(1);
    const all = (await admin.request('GET', '/api/admin/files?limit=10&offset=0'))
      .data as typeof list;
    expect(all.files).toEqual(
      expect.arrayContaining([
        expect.objectContaining({
          id,
          status: 'missing',
          size: 6,
          recordedSize: 6,
          actualSize: null,
          scope: 'group',
        }),
        expect.objectContaining({
          id: 'orphan-file',
          status: 'orphan',
          ownerId: null,
          ownerName: null,
          scope: 'unlinked',
          size: 3,
          recordedSize: null,
          actualSize: 3,
        }),
      ]),
    );
    expect((await admin.request('GET', '/api/admin/files?limit=0')).status).toBe(400);
    expect((await admin.request('GET', '/api/admin/files?offset=-1')).status).toBe(400);
  });

  it('后台系统设置仅管理员可读写、参数校验严格、重启持久化并即时生效', async () => {
    const { admin, bob } = await setup();
    const guest = createApiClient(s.baseUrl);
    expect((await guest.request('GET', '/api/admin/settings')).status).toBe(401);
    expect((await bob.request('GET', '/api/admin/settings')).status).toBe(403);
    expect(
      (
        await bob.request('PUT', '/api/admin/settings', {
          title: 'Nope',
          trustProxy: true,
          maxUploadMb: 50,
          maxGroupMembers: 20,
          sessionDays: 7,
        })
      ).status,
    ).toBe(403);

    expect((await admin.request('GET', '/api/admin/settings')).data).toEqual({
      title: 'Seplex',
      trustProxy: false,
      maxUploadMb: 100,
      maxGroupMembers: 50,
      sessionDays: 30,
      allowMemberPrivateChat: true,
      allowMemberAdminChat: true,
      allowGroupCreate: true,
    });

    // 非法范围拒绝
    const validPerms = {
      allowMemberPrivateChat: true,
      allowMemberAdminChat: true,
      allowGroupCreate: true,
    };
    for (const invalid of [
      { ...validPerms, title: '   ', trustProxy: false, maxUploadMb: 100, maxGroupMembers: 50, sessionDays: 30 },
      { ...validPerms, title: 'Seplex', trustProxy: false, maxUploadMb: 0, maxGroupMembers: 50, sessionDays: 30 },
      {
        ...validPerms,
        title: 'Seplex',
        trustProxy: false,
        maxUploadMb: 100,
        maxGroupMembers: 0,
        sessionDays: 30,
      },
      {
        ...validPerms,
        title: 'Seplex',
        trustProxy: false,
        maxUploadMb: 100,
        maxGroupMembers: 50,
        sessionDays: 366,
      },
    ]) {
      expect((await admin.request('PUT', '/api/admin/settings', invalid)).status).toBe(400);
    }

    const updated = {
      title: '私有聊天室',
      trustProxy: true,
      maxUploadMb: 256,
      maxGroupMembers: 1,
      sessionDays: 7,
      allowMemberPrivateChat: false,
      allowMemberAdminChat: true,
      allowGroupCreate: false,
    };
    const put = await admin.request('PUT', '/api/admin/settings', updated);
    expect(put.status).toBe(200);
    expect(put.data).toEqual(updated);
    expect((await guest.request('GET', '/api/setup/status')).data).toMatchObject({
      title: '私有聊天室',
    });

    // maxGroupMembers=1 即时生效：拉 bob 进群被拒绝
    const bobUser = (
      (await admin.request('GET', '/api/users')).data as {
        users: Array<{ id: string; username: string }>;
      }
    ).users.find((u) => u.username === BOB.username)!;
    const tooMany = await admin.request('POST', '/api/groups', {
      name: '超限群',
      memberIds: [bobUser.id],
    });
    expect(tooMany.status).toBe(400);
    expect((tooMany.data as { error: { code: string } }).error.code).toBe('GROUP_LIMIT_EXCEEDED');

    // sessionDays=7 对新登录立即生效
    const freshLogin = await fetch(`${s.baseUrl}/api/auth/login`, {
      method: 'POST',
      headers: { 'content-type': 'application/json', 'x-seplex-client': 'web' },
      body: JSON.stringify(ADMIN),
    });
    expect(freshLogin.status).toBe(200);
    const cookie = freshLogin.headers.getSetCookie()[0] ?? '';
    const expiresMatch = /Expires=([^;]+)/i.exec(cookie);
    expect(expiresMatch).toBeTruthy();
    const diffDays = (Date.parse(expiresMatch![1]!) - Date.now()) / (24 * 3600 * 1000);
    expect(diffDays).toBeGreaterThan(6.5);
    expect(diffDays).toBeLessThan(7.5);

    // 重启后持久化保留
    const dataDir = s.dataDir;
    await s.app.close();
    s = await startTestServer({ dataDir });
    const adminAfter = createApiClient(s.baseUrl, admin.cookie);
    expect((await adminAfter.request('GET', '/api/admin/settings')).data).toEqual(updated);
  });

  it('trustProxy 开关在后台切换后无需重启即可影响限流 IP 识别', async () => {
    s = await startTestServer({ overrides: { rateLimitStrict: 1 } });
    const { client: admin } = await setupAdmin(s);

    // 默认 trustProxy=false：不同 X-Forwarded-For 仍共用本机回环 IP，第二次即触发 429
    const r1 = await createApiClient(s.baseUrl).request(
      'POST',
      '/api/auth/login',
      { ...ADMIN, password: 'WrongPassword99' },
      { 'x-forwarded-for': '203.0.113.10' },
    );
    expect(r1.status).toBe(401);
    const r2 = await createApiClient(s.baseUrl).request(
      'POST',
      '/api/auth/login',
      { ...ADMIN, password: 'WrongPassword99' },
      { 'x-forwarded-for': '203.0.113.11' },
    );
    expect(r2.status).toBe(429);

    // 在后台开启 trustProxy 后，不同 X-Forwarded-For 按独立客户端 IP 计数
    expect(
      (
        await admin.request('PUT', '/api/admin/settings', {
          title: 'Seplex',
          trustProxy: true,
          maxUploadMb: 100,
          maxGroupMembers: 50,
          sessionDays: 30,
          allowMemberPrivateChat: true,
          allowMemberAdminChat: true,
          allowGroupCreate: true,
        })
      ).status,
    ).toBe(200);
    const r3 = await createApiClient(s.baseUrl).request(
      'POST',
      '/api/auth/login',
      { ...ADMIN, password: 'WrongPassword99' },
      { 'x-forwarded-for': '203.0.113.12' },
    );
    expect(r3.status).toBe(401);
    const r4 = await createApiClient(s.baseUrl).request(
      'POST',
      '/api/auth/login',
      { ...ADMIN, password: 'WrongPassword99' },
      { 'x-forwarded-for': '203.0.113.13' },
    );
    expect(r4.status).toBe(401);
  });

  it('后台成员管理支持查询、角色切换、删除保护与删号群主移交', async () => {
    const { admin, bob } = await setup();
    const guest = createApiClient(s.baseUrl);
    expect((await guest.request('GET', '/api/admin/users')).status).toBe(401);
    expect((await bob.request('GET', '/api/admin/users')).status).toBe(403);

    const list = (await admin.request('GET', '/api/admin/users')).data as {
      users: Array<{
        id: string;
        username: string;
        role: 'admin' | 'user';
        deviceCount: number;
        groupCount: number;
        messageCount: number;
      }>;
    };
    expect(list.users).toHaveLength(2);
    const adminRow = list.users.find((u) => u.username === ADMIN.username)!;
    const bobRow = list.users.find((u) => u.username === BOB.username)!;
    expect(adminRow).toMatchObject({ role: 'admin', deviceCount: 1 });
    expect(bobRow).toMatchObject({ role: 'user', deviceCount: 0 });

    // 不能修改或删除自身
    expect(
      (await admin.request('PATCH', `/api/admin/users/${adminRow.id}/role`, { role: 'user' }))
        .status,
    ).toBe(400);
    expect((await admin.request('DELETE', `/api/admin/users/${adminRow.id}`)).status).toBe(400);

    // 提权 bob 为管理员，再降回普通成员
    const promoted = await admin.request('PATCH', `/api/admin/users/${bobRow.id}/role`, {
      role: 'admin',
    });
    expect(promoted.status).toBe(200);
    expect((promoted.data as { user: { role: string } }).user.role).toBe('admin');

    const demoted = await admin.request('PATCH', `/api/admin/users/${bobRow.id}/role`, {
      role: 'user',
    });
    expect(demoted.status).toBe(200);
    expect((demoted.data as { user: { role: string } }).user.role).toBe('user');

    // bob 创建群并拉 admin 进群；删除 bob 后群主自动移交给 admin
    const g = await bob.request('POST', '/api/groups', {
      name: 'Bob 群',
      memberIds: [adminRow.id],
    });
    expect(g.status).toBe(201);
    const groupId = (g.data as { group: { id: string } }).group.id;

    expect((await admin.request('DELETE', `/api/admin/users/${bobRow.id}`)).status).toBe(204);
    const detail = (await admin.request('GET', `/api/groups/${groupId}`)).data as {
      group: { ownerId: string; members: Array<{ userId: string }> };
    };
    expect(detail.group.ownerId).toBe(adminRow.id);
    expect(detail.group.members).toHaveLength(1);
  });

  it('后台群聊管理支持统计空间/消息，单群定时清空支持可选是否应用到已有历史消息', async () => {
    let now = Date.parse('2026-06-01T00:00:00.000Z');
    s = await startTestServer({ clock: () => now });
    const { client: admin } = await setupAdmin(s);
    await addDevice(admin, 'admin-dev', 0, 1);

    const gRes = await admin.request('POST', '/api/groups', { name: '清空策略测试群' });
    expect(gRes.status).toBe(201);
    const groupId = (gRes.data as { group: { id: string } }).group.id;

    // 上传附件并发送一条旧消息（模拟 10 天前发出）
    const blob = await admin.request('POST', '/api/attachments', Buffer.from('0123456789'), {
      'content-type': 'application/octet-stream',
    });
    const aid = (blob.data as { id: string }).id;
    const oldMsg = await admin.request('POST', `/api/groups/${groupId}/messages`, {
      ...groupMessage(admin.deviceId!),
      attachmentIds: [aid],
    });
    expect(oldMsg.status).toBe(201);
    expect((oldMsg.data as { message: { expiresAt: string | null } }).message.expiresAt).toBeNull();

    // 推进 10 天
    now += 10 * 86_400_000;

    // 先仅设置 7 天清空但不勾选 applyToExisting：旧消息保持有效，新消息自动带 7 天 expiresAt
    const patchOnlyNew = await admin.request('PATCH', `/api/admin/groups/${groupId}`, {
      autoClearDays: 7,
      applyToExisting: false,
    });
    expect(patchOnlyNew.status).toBe(200);
    expect(
      (patchOnlyNew.data as { group: { autoClearDays: number; activeMessageCount: number } }).group,
    ).toMatchObject({ autoClearDays: 7, activeMessageCount: 1 });

    const newMsg = await admin.request('POST', `/api/groups/${groupId}/messages`, {
      ...groupMessage(admin.deviceId!),
      ciphertext: 'bmV3bXNn',
    });
    expect(newMsg.status).toBe(201);
    const newExp = (newMsg.data as { message: { expiresAt: string | null } }).message.expiresAt;
    expect(newExp).toBe(new Date(now + 7 * 86_400_000).toISOString());

    // 查询群聊统计
    const stats = (await admin.request('GET', '/api/admin/groups')).data as {
      summary: { totalGroups: number; totalMessages: number; activeMessages: number; totalStorageBytes: number };
      groups: Array<{ id: string; storageBytes: number; messageCount: number; activeMessageCount: number }>;
    };
    expect(stats.summary).toMatchObject({
      totalGroups: 1,
      totalMessages: 2,
      activeMessages: 2,
      totalStorageBytes: 10,
    });

    // 勾选 applyToExisting=true 再次设置 7 天清空：10 天前的旧消息立即被清扫，刚发的新消息保留
    const patchApply = await admin.request('PATCH', `/api/admin/groups/${groupId}`, {
      autoClearDays: 7,
      applyToExisting: true,
    });
    expect(patchApply.status).toBe(200);
    expect(
      (patchApply.data as { group: { activeMessageCount: number; storageBytes: number } }).group,
    ).toMatchObject({ activeMessageCount: 1, storageBytes: 0 });

    // 解散群聊
    expect((await admin.request('DELETE', `/api/admin/groups/${groupId}`)).status).toBe(204);
    expect(
      ((await admin.request('GET', '/api/admin/groups')).data as { groups: unknown[] }).groups,
    ).toHaveLength(0);
  });

  it('三项独立权限开关按角色实时生效，且支持个人与群头像上传、读取与清理', async () => {
    const { admin, bob } = await setup();
    const bobDev = await addDevice(bob, 'BobPC', 51, 1);
    const { client: carol, userId: carolId } = await makeUser(s, admin, {
      username: 'carol_perm', password: 'CarolPassword99',
    });
    const carolDev = await addDevice(carol, 'CarolPC', 61, 1);

    const users = (
      (await admin.request('GET', '/api/users')).data as {
        users: Array<{ id: string; username: string; devices: Array<{ id: string }> }>;
      }
    ).users;
    const adminUser = users.find((u) => u.username === ADMIN.username)!;
    const bobUser = users.find((u) => u.username === BOB.username)!;

    // 1. 仅关闭普通成员互相私聊：bob -> carol 被拒 403，bob -> admin 仍允许，bob 建群仍允许
    expect(
      (
        await admin.request('PUT', '/api/admin/settings', {
          title: 'Seplex',
          trustProxy: false,
          maxUploadMb: 100,
          maxGroupMembers: 50,
          sessionDays: 30,
          allowMemberPrivateChat: false,
          allowMemberAdminChat: true,
          allowGroupCreate: true,
        })
      ).status,
    ).toBe(200);
    const sendTo = (id: string, deviceId: string) =>
      bob.request('POST', '/api/messages', directMessage(bobDev, id, [envelope(deviceId)]));
    expect((await sendTo(carolId, carolDev)).status).toBe(403);
    expect((await sendTo(adminUser.id, adminUser.devices[0]!.id)).status).toBe(201);

    // 2. 再关闭普通成员私聊管理员与建群：bob -> admin 被拒 403、bob 建群被拒 403；admin 仍可建群与私聊
    expect(
      (
        await admin.request('PUT', '/api/admin/settings', {
          title: 'Seplex',
          trustProxy: false,
          maxUploadMb: 100,
          maxGroupMembers: 50,
          sessionDays: 30,
          allowMemberPrivateChat: false,
          allowMemberAdminChat: false,
          allowGroupCreate: false,
        })
      ).status,
    ).toBe(200);
    expect((await sendTo(adminUser.id, adminUser.devices[0]!.id)).status).toBe(403);
    expect((await bob.request('POST', '/api/groups', { name: '禁止建群', memberIds: [] })).status).toBe(
      403,
    );
    const adminGroup = await admin.request('POST', '/api/groups', {
      name: '管理员群',
      memberIds: [bobUser.id],
    });
    expect(adminGroup.status).toBe(201);
    const gid = (adminGroup.data as { group: { id: string } }).group.id;

    // 3. 个人头像与群头像上传、读取、魔数校验与旧文件清理
    const pngBytes = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 0x00, 0x01]);
    expect(
      (
        await bob.request('PUT', '/api/users/me/avatar', Buffer.from('not-an-image'), {
          'content-type': 'image/png',
        })
      ).status,
    ).toBe(400);
    const upUser = await bob.request('PUT', '/api/users/me/avatar', pngBytes, {
      'content-type': 'image/png',
    });
    expect(upUser.status).toBe(200);
    const userAvatarId = (upUser.data as { user: { avatarId: string } }).user.avatarId;
    expect(userAvatarId).toMatch(/\.png$/);
    expect(fs.existsSync(path.join(s.dataDir, 'avatars', userAvatarId))).toBe(true);
    expect((await admin.request('GET', `/api/avatars/${userAvatarId}`)).status).toBe(200);
    // 即使目录内存在同扩展名文件，也只允许读取上传接口生成的 UUIDv4 文件名。
    const invalidAvatar = `${'a'.repeat(36)}.png`;
    fs.writeFileSync(path.join(s.dataDir, 'avatars', invalidAvatar), pngBytes);
    expect((await admin.request('GET', `/api/avatars/${invalidAvatar}`)).status).toBe(404);

    // 非群主非管理员不能改群头像
    expect(
      (
        await bob.request('PUT', `/api/groups/${gid}/avatar`, pngBytes, {
          'content-type': 'image/png',
        })
      ).status,
    ).toBe(403);
    const upGroup = await admin.request('PUT', `/api/groups/${gid}/avatar`, pngBytes, {
      'content-type': 'image/png',
    });
    expect(upGroup.status).toBe(200);
    const groupAvatarId = (upGroup.data as { group: { avatarId: string } }).group.avatarId;
    expect(fs.existsSync(path.join(s.dataDir, 'avatars', groupAvatarId))).toBe(true);

    // 移除头像清理磁盘文件
    expect((await bob.request('DELETE', '/api/users/me/avatar')).status).toBe(200);
    expect(fs.existsSync(path.join(s.dataDir, 'avatars', userAvatarId))).toBe(false);
    expect((await admin.request('DELETE', `/api/groups/${gid}/avatar`)).status).toBe(200);
    expect(fs.existsSync(path.join(s.dataDir, 'avatars', groupAvatarId))).toBe(false);
  });

  it('用户与管理员均可自由更改用户名并校验格式与唯一性', async () => {
    const { admin, bob } = await setup();
    const list = (await admin.request('GET', '/api/admin/users')).data as {
      users: Array<{ id: string; username: string }>;
    };
    const adminRow = list.users.find((u) => u.username === ADMIN.username)!;
    const bobRow = list.users.find((u) => u.username === BOB.username)!;

    // 1. 用户自助修改用户名：非法格式 400、重名 409、合法 200
    expect((await bob.request('PATCH', '/api/users/me/profile', { username: 'ab' })).status).toBe(
      400,
    );
    const conflictSelf = await bob.request('PATCH', '/api/users/me/profile', {
      username: ADMIN.username,
    });
    expect(conflictSelf.status).toBe(409);
    expect((conflictSelf.data as { error: { code: string } }).error.code).toBe('USERNAME_TAKEN');

    const selfUpdated = await bob.request('PATCH', '/api/users/me/profile', {
      username: 'bob_renamed',
      displayName: 'Bob New',
    });
    expect(selfUpdated.status).toBe(200);
    expect((selfUpdated.data as { user: { username: string; displayName: string } }).user).toMatchObject({
      username: 'bob_renamed',
      displayName: 'Bob New',
    });

    // 保持为自身当前用户名同样允许
    expect(
      (await bob.request('PATCH', '/api/users/me/profile', { username: 'bob_renamed' })).status,
    ).toBe(200);

    // 旧用户名无法登录，新用户名可正常登录
    const loginClient = createApiClient(s.baseUrl);
    expect(
      (await loginClient.request('POST', '/api/auth/login', {
        username: BOB.username,
        password: BOB.password,
      })).status,
    ).toBe(401);
    expect(
      (await loginClient.request('POST', '/api/auth/login', {
        username: 'bob_renamed',
        password: BOB.password,
      })).status,
    ).toBe(200);

    // 2. 管理员修改他人与自己的用户名：普通用户无权 403、重名 409、不存在 404、合法 200
    expect(
      (
        await bob.request('PATCH', `/api/admin/users/${adminRow.id}/username`, {
          username: 'hijack_admin',
        })
      ).status,
    ).toBe(403);
    expect(
      (
        await admin.request('PATCH', '/api/admin/users/nonexistent/username', {
          username: 'nobody_123',
        })
      ).status,
    ).toBe(404);
    expect(
      (
        await admin.request('PATCH', `/api/admin/users/${bobRow.id}/username`, {
          username: ADMIN.username,
        })
      ).status,
    ).toBe(409);

    const adminRenameBob = await admin.request('PATCH', `/api/admin/users/${bobRow.id}/username`, {
      username: 'bob_by_admin',
    });
    expect(adminRenameBob.status).toBe(200);
    expect((adminRenameBob.data as { user: { username: string } }).user.username).toBe(
      'bob_by_admin',
    );

    const adminRenameSelf = await admin.request(
      'PATCH',
      `/api/admin/users/${adminRow.id}/username`,
      { username: 'root_admin' },
    );
    expect(adminRenameSelf.status).toBe(200);
    expect((adminRenameSelf.data as { user: { username: string } }).user.username).toBe(
      'root_admin',
    );

    const adminLogin = createApiClient(s.baseUrl);
    expect(
      (
        await adminLogin.request('POST', '/api/auth/login', {
          username: 'root_admin',
          password: ADMIN.password,
        })
      ).status,
    ).toBe(200);
  });

  it('关于接口仅管理员可访问，更新检查支持 SemVer 比对、缓存与异常兜底', async () => {
    expect(normalizeDisplayVersion('0.1.0')).toBe('v0.1.0');
    expect(normalizeDisplayVersion('V1.2.3')).toBe('v1.2.3');
    expect(normalizeDisplayVersion('dev')).toBe('dev');
    expect(compareSemver('v0.1.0', 'v0.2.0')).toBe(-1);
    expect(compareSemver('v0.1.0', 'v0.1.0')).toBe(0);
    expect(compareSemver('v0.2.0', 'v0.1.0')).toBe(1);
    expect(compareSemver('v1.0.0-beta.1', 'v1.0.0')).toBe(-1);
    expect(compareSemver('v1.0.0-beta.2', 'v1.0.0-beta.10')).toBe(-1);
    expect(compareSemver('dev', 'v0.1.0')).toBeNull();
    expect(determineUpdateStatus('v0.1.0', 'v0.2.0')).toBe('update_available');
    expect(determineUpdateStatus('v0.1.0', 'v0.1.0')).toBe('up_to_date');
    expect(determineUpdateStatus('v0.2.0', 'v0.1.0')).toBe('ahead');
    expect(determineUpdateStatus('dev', 'v0.1.0')).toBe('unknown');

    let now = Date.parse('2027-01-03T00:00:00.000Z');
    let fetchCalls = 0;
    let mockResponse: () => Promise<Response> = async () =>
      new Response(
        JSON.stringify({
          tag_name: 'v0.2.0',
          name: 'Seplex v0.2.0',
          html_url: 'https://github.com/hyrchen/Seplex/releases/tag/v0.2.0',
          published_at: '2027-01-02T12:00:00Z',
          body: '新增后台关于页面与更新检查',
        }),
        { status: 200, headers: { 'content-type': 'application/json' } },
      );

    s = await startTestServer({
      clock: () => now,
      appVersion: '0.1.0',
      updateFetch: async () => {
        fetchCalls += 1;
        return mockResponse();
      },
    });
    const { client: admin } = await setupAdmin(s);
    const { client: bob } = await makeUser(s, admin, BOB);
    const guest = createApiClient(s.baseUrl);

    // 权限边界
    expect((await guest.request('GET', '/api/admin/about')).status).toBe(401);
    expect((await guest.request('POST', '/api/admin/about/check-update')).status).toBe(401);
    expect((await bob.request('GET', '/api/admin/about')).status).toBe(403);
    expect((await bob.request('POST', '/api/admin/about/check-update')).status).toBe(403);

    // 初始加载不触发外部请求
    const initial = await admin.request('GET', '/api/admin/about');
    expect(initial.status).toBe(200);
    expect(fetchCalls).toBe(0);
    expect(initial.data).toEqual({
      version: 'v0.1.0',
      repositoryUrl: 'https://github.com/hyrchen/Seplex',
      lastUpdateCheck: null,
    });

    // 首次检查：命中新版本
    const first = await admin.request('POST', '/api/admin/about/check-update');
    expect(first.status).toBe(200);
    expect(fetchCalls).toBe(1);
    expect(first.data).toEqual({
      checkedAt: '2027-01-03T00:00:00.000Z',
      currentVersion: 'v0.1.0',
      latestVersion: 'v0.2.0',
      status: 'update_available',
      releaseName: 'Seplex v0.2.0',
      releaseUrl: 'https://github.com/hyrchen/Seplex/releases/tag/v0.2.0',
      publishedAt: '2027-01-02T12:00:00.000Z',
      releaseNotes: '新增后台关于页面与更新检查',
      cached: false,
    });

    // 5 分钟内重复检查命中缓存
    now += 60_000;
    const cached = await admin.request('POST', '/api/admin/about/check-update');
    expect(cached.status).toBe(200);
    expect(fetchCalls).toBe(1);
    expect(cached.data).toMatchObject({
      latestVersion: 'v0.2.0',
      status: 'update_available',
      cached: true,
    });

    // GET /api/admin/about 同步返回最近一次检查结果
    const afterAbout = await admin.request('GET', '/api/admin/about');
    expect(afterAbout.status).toBe(200);
    expect(afterAbout.data).toMatchObject({
      lastUpdateCheck: expect.objectContaining({
        latestVersion: 'v0.2.0',
        status: 'update_available',
      }),
    });

    // 超过 5 分钟缓存过期：限流返回 502 友好提示
    now += 5 * 60_000;
    mockResponse = async () => new Response('rate limited', { status: 403 });
    const limited = await admin.request('POST', '/api/admin/about/check-update');
    expect(limited.status).toBe(502);
    expect(fetchCalls).toBe(2);
    expect(limited.data).toMatchObject({
      error: { message: 'GitHub API 请求受限，请稍后再试' },
    });

    // 网络失败返回 502 友好提示
    mockResponse = async () => {
      throw new Error('network down');
    };
    const netErr = await admin.request('POST', '/api/admin/about/check-update');
    expect(netErr.status).toBe(502);
    expect(fetchCalls).toBe(3);
    expect(netErr.data).toMatchObject({
      error: { message: '无法连接 GitHub，请检查服务器网络后重试' },
    });
  });
});
