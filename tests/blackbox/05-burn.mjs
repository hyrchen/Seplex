import {
  assertCond,
  bootstrapAdmin,
  createInvitedUser,
  expectErrorCode,
  expectStatus,
  registerDevice,
  sleep,
  textB64,
  toMs,
} from './harness.mjs';

export default {
  name: '5. 阅后即焚（view_once 生命周期 / seconds 宽限到期强删）',
  env: { SEPRIL_BURN_GRACE_SECONDS: '1', SEPRIL_EXPIRY_SWEEP_MS: '200' },
  async run({ server, log }) {
    const { admin } = await bootstrapAdmin(server);
    const alice = await createInvitedUser(server, admin, 'alice_burn', 'AlicePass#12345');
    const bob = await createInvitedUser(server, admin, 'bob_burn', 'BobPass#12345');

    const a1 = (await registerDevice(alice.client, 'Alice-Burn-1', 2)).device;
    const b1 = (await registerDevice(bob.client, 'Bob-Burn-1', 2)).device;

    async function sendBurnMessage(burn, label) {
      const cipher = `BURN-${label}-CIPHERTEXT-PAYLOAD`;
      const res = await alice.client.request({
        method: 'POST',
        path: '/api/messages',
        body: {
          toUserId: bob.user.id,
          senderDeviceId: a1.id,
          burn,
          retention: { mode: 'forever' },
          envelopes: [{ recipientDeviceId: b1.id, olmType: 0, ciphertext: textB64(cipher) }],
          attachmentIds: [],
        },
        deviceId: a1.id,
      });
      expectStatus(res, 201, `发送 ${label} 消息`);
      return { id: res.json.message.id, cipher, b64: textB64(cipher) };
    }

    async function bobFetch(preview) {
      const res = await bob.client.request({
        method: 'GET',
        path: `/api/conversations/${alice.user.id}/messages`,
        deviceId: b1.id,
      });
      expectStatus(res, 200, 'Bob 拉取会话消息');
      return { res, msg: res.json.messages.find((m) => m.id === preview.id) };
    }

    // ---------- view_once ----------
    const viewOnce = await sendBurnMessage({ mode: 'view_once' }, 'VIEW_ONCE');
    const history1 = await bobFetch(viewOnce);
    assertCond(history1.msg, 'view_once 消息应在历史列表中存在');
    assertCond(history1.msg.envelope === null, '阅后即焚消息历史列表 envelope 必须为 null');
    assertCond(
      history1.msg.burn?.mode === 'view_once',
      `burn.mode 应为 view_once: ${JSON.stringify(history1.msg.burn)}`,
    );
    assertCond(history1.msg.revealedAt == null, '未 reveal 前 revealedAt 应为 null');
    assertCond(!history1.res.text.includes(viewOnce.b64), '历史列表响应泄露了阅后即焚密文');

    // 非收件设备/非参与者不可 reveal
    const wrongDevice = await alice.client.request({
      method: 'POST',
      path: `/api/messages/${viewOnce.id}/reveal`,
      deviceId: a1.id,
    });
    assertCond(
      [403, 404, 409].includes(wrongDevice.status),
      `发送方 reveal 应被拒绝，实际 ${wrongDevice.status}`,
    );

    const reveal1 = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${viewOnce.id}/reveal`,
      deviceId: b1.id,
    });
    expectStatus(reveal1, 200, '首次 reveal');
    assertCond(reveal1.json.envelope?.ciphertext, `reveal 应返回信封密文: ${reveal1.text}`);
    assertCond(
      Buffer.from(reveal1.json.envelope.ciphertext, 'base64').toString('utf8') === viewOnce.cipher,
      'reveal 返回密文与发送时信封不一致',
    );
    assertCond(reveal1.json.revealedAt, 'reveal 应返回 revealedAt');
    assertCond(
      reveal1.json.destroyAt === null,
      `view_once 的 destroyAt 应为 null: ${reveal1.text}`,
    );
    assertCond(
      reveal1.json.burn?.mode === 'view_once',
      `reveal 返回 burn.mode 不符: ${reveal1.text}`,
    );

    // 再次 reveal（destroy 之前）应仍可取得密文（幂等，不重置 revealedAt）
    const reveal2 = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${viewOnce.id}/reveal`,
      deviceId: b1.id,
    });
    expectStatus(reveal2, 200, '再次 reveal');
    assertCond(
      toMs(reveal2.json.revealedAt) === toMs(reveal1.json.revealedAt),
      '重复 reveal 不应改写 revealedAt',
    );

    // 历史列表依然不返回 envelope
    const history2 = await bobFetch(viewOnce);
    assertCond(history2.msg.envelope === null, 'reveal 后历史列表 envelope 仍应为 null');
    assertCond(history2.msg.revealedAt, 'reveal 后历史列表应写入 revealedAt');
    assertCond(
      history2.msg.status === 'viewed',
      `reveal 后 status 应为 viewed，实际 ${history2.msg.status}`,
    );

    // destroy → 幂等，之后再 reveal 返回 409 MESSAGE_GONE
    const destroy1 = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${viewOnce.id}/destroy`,
      deviceId: b1.id,
    });
    expectStatus(destroy1, 204, 'destroy');
    const destroy2 = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${viewOnce.id}/destroy`,
      deviceId: b1.id,
    });
    expectStatus(destroy2, 204, 'destroy 幂等');

    const revealAfterDestroy = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${viewOnce.id}/reveal`,
      deviceId: b1.id,
    });
    expectErrorCode(revealAfterDestroy, 409, 'MESSAGE_GONE');
    const history3 = await bobFetch(viewOnce);
    if (history3.msg) {
      assertCond(
        history3.msg.status === 'destroyed',
        `destroy 后 status 应为 destroyed: ${history3.msg.status}`,
      );
      assertCond(history3.msg.envelope === null, 'destroy 后 envelope 必须为 null');
    }
    log(
      'view_once：历史列表无 envelope，reveal 返回密文并写 revealedAt，destroy 后 reveal 409 MESSAGE_GONE',
    );

    // ---------- seconds 模式 ----------
    const secondsMsg = await sendBurnMessage({ mode: 'seconds', seconds: 2 }, 'SECONDS');
    const historyS0 = await bobFetch(secondsMsg);
    assertCond(
      historyS0.msg && historyS0.msg.envelope === null,
      'seconds 模式历史列表 envelope 必须为 null',
    );

    const revealS = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${secondsMsg.id}/reveal`,
      deviceId: b1.id,
    });
    expectStatus(revealS, 200, 'seconds 模式 reveal');
    assertCond(revealS.json.destroyAt, `seconds 模式 reveal 应返回 destroyAt: ${revealS.text}`);
    const revealedAtMs = toMs(revealS.json.revealedAt);
    const destroyAtMs = toMs(revealS.json.destroyAt);
    assertCond(
      Math.abs(destroyAtMs - (revealedAtMs + 2000)) < 50,
      `destroyAt 应约等于 revealedAt + 2000ms（实际差 ${destroyAtMs - revealedAtMs}ms）`,
    );

    // 清扫后应保留不可查看的状态记录。
    const graceSeconds = Number(server.env.SEPRIL_BURN_GRACE_SECONDS ?? '1');
    const sweepMs = Number(server.env.SEPRIL_EXPIRY_SWEEP_MS ?? '200');
    const waitMs = 2000 + graceSeconds * 1000 + sweepMs * 2 + 2500;
    await sleep(waitMs);

    const revealAfterExpiry = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${secondsMsg.id}/reveal`,
      deviceId: b1.id,
    });
    assertCond(
      [409, 404].includes(revealAfterExpiry.status),
      `宽限期满后 reveal 应返回 409 MESSAGE_GONE（或 404），实际 ${revealAfterExpiry.status} ${revealAfterExpiry.text}`,
    );
    if (revealAfterExpiry.status === 409) {
      expectErrorCode(revealAfterExpiry, 409, 'MESSAGE_GONE');
    }
    const historyS1 = await bobFetch(secondsMsg);
    assertCond(
      historyS1.msg?.status === 'destroyed' && historyS1.msg.envelope === null,
      '过期后应留痕但没有信封',
    );
    assertCond(!historyS1.res.text.includes(secondsMsg.b64), '过期后响应仍含密文');
    log(`seconds 模式宽限期（${graceSeconds}s）到期后服务端强删消息（等待 ${waitMs}ms 验证）`);

    // view_once 兜底 1800s 说明：该场景耗时过长，不在此脚本内等待；契约条件由单元测试覆盖。
    log('备注：view_once 1800s 服务端兜底删除未做耗时等待测试（按约定注明）');
  },
};
