import crypto from 'node:crypto';
import {
  assertCond,
  bootstrapAdmin,
  createInvitedUser,
  expectErrorCode,
  expectStatus,
  registerDevice,
  sleep,
  textB64,
} from './harness.mjs';

export default {
  name: '6. 保留策略与附件（retention 到期硬删 / 附件上传下载鉴权 / 超限 413 / 生命周期级联删除）',
  env: { SEPRIL_MAX_UPLOAD_MB: '1', SEPRIL_EXPIRY_SWEEP_MS: '200' },
  async run({ server, log }) {
    const { admin } = await bootstrapAdmin(server);
    const alice = await createInvitedUser(server, admin, 'alice_att', 'AlicePass#12345');
    const bob = await createInvitedUser(server, admin, 'bob_att', 'BobPass#12345');
    const carol = await createInvitedUser(server, admin, 'carol_att', 'CarolPass#1234');

    const a1 = (await registerDevice(alice.client, 'Alice-Att-1', 2)).device;
    const b1 = (await registerDevice(bob.client, 'Bob-Att-1', 2)).device;
    const c1 = (await registerDevice(carol.client, 'Carol-Att-1', 2)).device;

    // ---------- 附件上传 ----------
    const blob1 = crypto.randomBytes(4096);
    const up1 = await alice.client.request({
      method: 'POST',
      path: '/api/attachments',
      body: blob1,
      deviceId: a1.id,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    expectStatus(up1, 201, '上传附件');
    assertCond(up1.json.id && up1.json.size === blob1.length, `上传响应不符: ${up1.text}`);
    const att1 = up1.json.id;

    // 0 字节 → 400
    const emptyUp = await alice.client.request({
      method: 'POST',
      path: '/api/attachments',
      body: Buffer.alloc(0),
      deviceId: a1.id,
      headers: { 'Content-Type': 'application/octet-stream' },
    });
    expectStatus(emptyUp, 400, '0 字节附件上传');
    assertCond(emptyUp.json?.error?.code, `错误响应应包含 error.code: ${emptyUp.text}`);

    // 超过 1MB（SEPRIL_MAX_UPLOAD_MB=1）→ 413 PAYLOAD_TOO_LARGE
    const tooBig = Buffer.alloc(1024 * 1024 + 1024, 0x41);
    const bigUp = await alice.client.request({
      method: 'POST',
      path: '/api/attachments',
      body: tooBig,
      deviceId: a1.id,
      headers: { 'Content-Type': 'application/octet-stream' },
      timeoutMs: 30000,
    });
    expectErrorCode(bigUp, 413, 'PAYLOAD_TOO_LARGE');
    log('附件上传成功（201）、0 字节 400、超过 1MB 413');

    // 上传者本人可下载且内容一致
    const dlOwner = await alice.client.request({
      method: 'GET',
      path: `/api/attachments/${att1}`,
      deviceId: a1.id,
    });
    expectStatus(dlOwner, 200, '上传者下载附件');
    assertCond(dlOwner.body.equals(blob1), '上传者下载内容与原密文不一致');
    assertCond(
      String(dlOwner.headers['cache-control'] || '').includes('no-store'),
      `附件下载 Cache-Control 应包含 no-store: ${dlOwner.headers['cache-control']}`,
    );

    // 非参与者下载 → 404（隐藏资源存在性）
    const dlCarol = await carol.client.request({
      method: 'GET',
      path: `/api/attachments/${att1}`,
      deviceId: c1.id,
    });
    expectErrorCode(dlCarol, 404, 'NOT_FOUND');

    // 未登录下载 → 401
    const dlAnon = await server.client().request({
      method: 'GET',
      path: `/api/attachments/${att1}`,
    });
    expectStatus(dlAnon, 401, '未登录下载附件');

    // ---------- 绑定到普通消息：参与者下载 / 非参与者 404 ----------
    const bindRes = await alice.client.request({
      method: 'POST',
      path: '/api/messages',
      body: {
        toUserId: bob.user.id,
        senderDeviceId: a1.id,
        burn: { mode: 'off' },
        retention: { mode: 'forever' },
        envelopes: [
          { recipientDeviceId: b1.id, olmType: 0, ciphertext: textB64('ATTACHMENT-MSG-1') },
        ],
        attachmentIds: [att1],
      },
      deviceId: a1.id,
    });
    expectStatus(bindRes, 201, '绑定附件发送消息');
    const attMsgId = bindRes.json.message.id;
    assertCond(bindRes.json.message.hasAttachments === true, 'hasAttachments 应为 true');

    const dlBob = await bob.client.request({
      method: 'GET',
      path: `/api/attachments/${att1}`,
      deviceId: b1.id,
    });
    expectStatus(dlBob, 200, '收件人下载附件');
    assertCond(dlBob.body.equals(blob1), '收件人下载内容不一致');

    // 同一附件不能重复绑定到另一条消息
    const dupBind = await alice.client.request({
      method: 'POST',
      path: '/api/messages',
      body: {
        toUserId: bob.user.id,
        senderDeviceId: a1.id,
        burn: { mode: 'off' },
        retention: { mode: 'forever' },
        envelopes: [
          { recipientDeviceId: b1.id, olmType: 0, ciphertext: textB64('ATTACHMENT-MSG-DUP') },
        ],
        attachmentIds: [att1],
      },
      deviceId: a1.id,
    });
    expectStatus(dupBind, 400, '重复绑定已使用附件');

    // 发送者撤回 → 附件不可下载（blob 级联删除）
    const recallAttMsg = await alice.client.request({
      method: 'DELETE',
      path: `/api/messages/${attMsgId}`,
      deviceId: a1.id,
    });
    expectStatus(recallAttMsg, 204, '撤回带附件消息');
    const dlAfterRecall = await bob.client.request({
      method: 'GET',
      path: `/api/attachments/${att1}`,
      deviceId: b1.id,
    });
    assertCond(
      [404, 410].includes(dlAfterRecall.status),
      `撤回后附件应不可下载(404)，实际 ${dlAfterRecall.status}`,
    );
    log('参与者下载内容一致、非参与者 404、撤回后附件级联删除');

    // ---------- 阅后即焚消息销毁后附件不可下载 ----------
    async function uploadAndBind(burn, retention) {
      const blob = crypto.randomBytes(1024);
      const up = await alice.client.request({
        method: 'POST',
        path: '/api/attachments',
        body: blob,
        deviceId: a1.id,
        headers: { 'Content-Type': 'application/octet-stream' },
      });
      expectStatus(up, 201, '上传生命周期测试附件');
      const send = await alice.client.request({
        method: 'POST',
        path: '/api/messages',
        body: {
          toUserId: bob.user.id,
          senderDeviceId: a1.id,
          burn,
          retention,
          envelopes: [
            { recipientDeviceId: b1.id, olmType: 0, ciphertext: textB64('LIFECYCLE-MSG') },
          ],
          attachmentIds: [up.json.id],
        },
        deviceId: a1.id,
      });
      expectStatus(send, 201, '发送生命周期测试消息');
      return { attachmentId: up.json.id, messageId: send.json.message.id };
    }

    const burnAtt = await uploadAndBind({ mode: 'view_once' }, { mode: 'forever' });
    const destroyMsg = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${burnAtt.messageId}/destroy`,
      deviceId: b1.id,
    });
    expectStatus(destroyMsg, 204, 'destroy 阅后即焚消息（带附件）');
    const dlAfterDestroy = await bob.client.request({
      method: 'GET',
      path: `/api/attachments/${burnAtt.attachmentId}`,
      deviceId: b1.id,
    });
    assertCond(
      [404, 410].includes(dlAfterDestroy.status),
      `销毁后附件应不可下载(404)，实际 ${dlAfterDestroy.status}`,
    );

    // ---------- retention.duration 短时到期硬删除 ----------
    const retMsg = await uploadAndBind({ mode: 'off' }, { mode: 'duration', seconds: 2 });
    assertCond(retMsg.messageId && retMsg.attachmentId, 'retention 测试消息/附件创建失败');

    // 到期前可见
    const beforeExpire = await bob.client.request({
      method: 'GET',
      path: `/api/conversations/${alice.user.id}/messages`,
      deviceId: b1.id,
    });
    expectStatus(beforeExpire, 200);
    assertCond(
      beforeExpire.json.messages.some((m) => m.id === retMsg.messageId),
      'retention 到期前消息应可见',
    );

    const sweepMs = Number(server.env.SEPRIL_EXPIRY_SWEEP_MS ?? '200');
    await sleep(2000 + sweepMs * 3 + 1500);

    const afterExpire = await bob.client.request({
      method: 'GET',
      path: `/api/conversations/${alice.user.id}/messages`,
      deviceId: b1.id,
    });
    expectStatus(afterExpire, 200);
    assertCond(
      afterExpire.json.messages.some(
        (m) => m.id === retMsg.messageId && m.status === 'destroyed' && m.envelope === null,
      ),
      'retention.duration 到期后应留痕且不再返回信封',
    );
    const dlAfterExpire = await bob.client.request({
      method: 'GET',
      path: `/api/attachments/${retMsg.attachmentId}`,
      deviceId: b1.id,
    });
    assertCond(
      [404, 410].includes(dlAfterExpire.status),
      `过期后附件应不可下载(404)，实际 ${dlAfterExpire.status}`,
    );
    log('阅后即焚销毁与 retention.duration 到期后，消息与附件均已级联删除');
  },
};
