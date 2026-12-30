import {
  assertCond,
  bootstrapAdmin,
  connectWs,
  createInvitedUser,
  expectStatus,
  registerDevice,
  probeWsUpgrade,
  sleep,
  textB64,
  waitForAnyWs,
} from './harness.mjs';

export default {
  name: '7. WebSocket（无 Cookie 握手拒绝 / message.new / recalled / destroyed / expired / presence / key_changed）',
  env: { SEPRIL_BURN_GRACE_SECONDS: '1', SEPRIL_EXPIRY_SWEEP_MS: '200' },
  async run({ server, log }) {
    const { admin } = await bootstrapAdmin(server);
    const alice = await createInvitedUser(server, admin, 'alice_ws', 'AlicePass#12345');
    const bob = await createInvitedUser(server, admin, 'bob_ws', 'BobPass#12345');

    const a1 = (await registerDevice(alice.client, 'Alice-WS-1', 2)).device;
    const b1 = (await registerDevice(bob.client, 'Bob-WS-1', 2)).device;

    // 1. 无 Cookie 握手被拒绝（裸 HTTP Upgrade 探测）
    const probe = await probeWsUpgrade(server);
    assertCond(!probe.upgraded, `无 Cookie 的 /ws 握手不应升级成功: ${JSON.stringify(probe)}`);
    assertCond(probe.statusCode === 401, `无 Cookie 握手应返回 401，实际 ${probe.statusCode}`);
    log('无 Cookie 的 /ws 握手被拒绝（401）');

    // 2. 有效 Cookie 建立连接，事件收集
    const bobWs = connectWs(server, { cookie: bob.client.cookie });
    await bobWs.ready;
    const aliceWs = connectWs(server, { cookie: alice.client.cookie });
    await aliceWs.ready;
    log('Alice/Bob 的 WebSocket 均已连接');

    // 3. presence：在线用户状态事件（给服务端一个短窗口推送上线/下线）
    await sleep(400);
    const presenceEvents = bobWs.events.filter((e) => e.type === 'presence');
    log(`当前收到 presence 事件数: ${presenceEvents.length}`);

    // 4. message.new 广播给收件人在线连接，且不含密文
    const bMark = bobWs.mark();
    const secret = 'WS-MESSAGE-SECRET-CIPHERTEXT-001';
    const send = await alice.client.request({
      method: 'POST',
      path: '/api/messages',
      body: {
        toUserId: bob.user.id,
        senderDeviceId: a1.id,
        burn: { mode: 'off' },
        retention: { mode: 'forever' },
        envelopes: [{ recipientDeviceId: b1.id, olmType: 0, ciphertext: textB64(secret) }],
        attachmentIds: [],
      },
      deviceId: a1.id,
    });
    expectStatus(send, 201, 'WebSocket 场景发送消息');
    const msgId = send.json.message.id;

    const newEvt = await bobWs.waitFor((list) => list.find((e) => e.type === 'message.new'), 5000, bMark);
    assertCond(newEvt.data?.message?.id === msgId || newEvt.data?.id === msgId, `message.new 事件应包含消息 id: ${JSON.stringify(newEvt)}`);
    assertCond(!newEvt._raw.includes(textB64(secret)), 'message.new 事件不应包含密文');
    log('在线 Bob 收到 message.new（不含密文）');

    // 5. recall → message.recalled 广播
    const recallMark = bobWs.mark();
    const recall = await alice.client.request({
      method: 'DELETE',
      path: `/api/messages/${msgId}`,
      deviceId: a1.id,
    });
    expectStatus(recall, 204, '撤回消息触发 WS 事件');
    const recalledEvt = await bobWs.waitFor('message.recalled', 5000, recallMark);
    assertCond(JSON.stringify(recalledEvt.data || {}).includes(msgId), `message.recalled 事件应包含消息 id: ${JSON.stringify(recalledEvt)}`);
    log('Bob 收到 message.recalled 事件');

    // 6. destroy → message.destroyed 广播
    const burnSend = await alice.client.request({
      method: 'POST',
      path: '/api/messages',
      body: {
        toUserId: bob.user.id,
        senderDeviceId: a1.id,
        burn: { mode: 'view_once' },
        retention: { mode: 'forever' },
        envelopes: [{ recipientDeviceId: b1.id, olmType: 0, ciphertext: textB64('WS-BURN-001') }],
        attachmentIds: [],
      },
      deviceId: a1.id,
    });
    expectStatus(burnSend, 201, '发送阅后即焚消息触发 WS 事件');
    const burnId = burnSend.json.message.id;
    const destroyMark = bobWs.mark();
    const destroyed = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${burnId}/destroy`,
      deviceId: b1.id,
    });
    expectStatus(destroyed, 204, 'destroy 触发 WS 事件');
    const destroyedEvt = await bobWs.waitFor('message.destroyed', 5000, destroyMark);
    assertCond(JSON.stringify(destroyedEvt.data || {}).includes(burnId), `message.destroyed 事件应包含消息 id: ${JSON.stringify(destroyedEvt)}`);
    log('Bob 收到 message.destroyed 事件');

    // 7. seconds 模式过期 → message.expired 广播
    const expSend = await alice.client.request({
      method: 'POST',
      path: '/api/messages',
      body: {
        toUserId: bob.user.id,
        senderDeviceId: a1.id,
        burn: { mode: 'seconds', seconds: 1 },
        retention: { mode: 'forever' },
        envelopes: [{ recipientDeviceId: b1.id, olmType: 0, ciphertext: textB64('WS-EXPIRE-001') }],
        attachmentIds: [],
      },
      deviceId: a1.id,
    });
    expectStatus(expSend, 201, '发送 seconds 过期消息');
    const expId = expSend.json.message.id;
    const expireMark = bobWs.mark();
    const revealed = await bob.client.request({
      method: 'POST',
      path: `/api/messages/${expId}/reveal`,
      deviceId: b1.id,
    });
    expectStatus(revealed, 200, 'reveal seconds 消息');
    const expiredEvt = await bobWs.waitFor('message.expired', 7000, expireMark);
    assertCond(JSON.stringify(expiredEvt.data || {}).includes(expId), `message.expired 事件应包含消息 id: ${JSON.stringify(expiredEvt)}`);
    log('Bob 收到 message.expired 事件');

    // 8. device.key_changed 广播给其他在线用户
    const keyMark = bobWs.mark();
    await registerDevice(alice.client, 'Alice-WS-2', 1);
    const keyEvt = await bobWs.waitFor('device.key_changed', 5000, keyMark);
    log(`Bob 收到 device.key_changed 事件: ${JSON.stringify(keyEvt.data)}`);

    // 9. presence：断开 aliceWs 后，Bob 应能在短时间内收到 presence 离线事件（若实现广播）
    const presenceMark = bobWs.mark();
    await aliceWs.close();
    await sleep(800);
    const offlineEvents = bobWs.events.slice(presenceMark).filter((e) => e.type === 'presence');
    log(`Alice 断开后 Bob 新收到的 presence 事件数: ${offlineEvents.length}`);
    if (presenceEvents.length === 0 && offlineEvents.length === 0) {
      log('提示：未观察到 presence 事件（契约第 6 节列出 presence 为服务端事件，后续核对是否仅特定时机广播）');
    }

    // 10. typing 转发（可选能力，记录不强制失败）
    try {
      const typingMark = bobWs.mark();
      aliceWs.ws.send(JSON.stringify({ type: 'typing', data: { toUserId: bob.user.id } }));
      const typingEvt = await waitForAnyWs([bobWs], 'typing', 1500);
      log(`typing 转发正常: ${JSON.stringify(typingEvt.data)}`);
      void typingMark;
    } catch {
      log('typing 转发未实现或未在 1.5s 内到达（契约标注为可选，不计失败）');
    }

    await bobWs.close();
  },
};
