import fs from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { createApiClient, randomKeyB64, startTestServer, type TestServer } from './test-helpers.js';

const ADMIN = { username: 'admin_user', password: 'AdminPass1234!' };
const BOB = { username: 'bob_0001', password: 'BobPass12345!' };

describe('管理员概览与服务器文件', () => {
  let s: TestServer;
  afterEach(async () => s.close());

  async function setup() {
    s = await startTestServer();
    const admin = createApiClient(s.baseUrl);
    const token = s.stdoutLines.find((l) => l.startsWith('Setup token: '))!.slice(13);
    expect((await admin.request('POST', '/api/setup/admin', { token, ...ADMIN })).status).toBe(201);
    const invite = await admin.request('POST', '/api/invites', {});
    expect(invite.status).toBe(201);
    const bob = createApiClient(s.baseUrl);
    expect(
      (
        await bob.request('POST', '/api/auth/register', {
          ...BOB,
          inviteCode: (invite.data as { invite: { code: string } }).invite.code,
        })
      ).status,
    ).toBe(201);
    const device = await admin.request('POST', '/api/devices', {
      name: 'admin-device',
      identityKey: randomKeyB64(),
      oneTimeKeys: [{ keyId: 'k', key: randomKeyB64(1) }],
    });
    expect(device.status).toBe(201);
    admin.deviceId = (device.data as { device: { id: string } }).device.id;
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
      senderDeviceId: admin.deviceId,
      sessionId: 'session',
      ciphertext: 'c2VjcmV0',
      burn: { mode: 'off' },
      retention: { mode: 'forever' },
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
});
