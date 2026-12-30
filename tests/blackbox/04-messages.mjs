import {
  assertCond,
  bootstrapAdmin,
  createInvitedUser,
  expectErrorCode,
  expectStatus,
  registerDevice,
  textB64,
  toMs,
} from './harness.mjs';

export default {
  name: '4. 消息信封（多设备可见性隔离/越权读取/会话列表/撤回）',
  async run({ server, log }) {
    const { admin } = await bootstrapAdmin(server);
    const alice = await createInvitedUser(server, admin, 'alice_msg', 'AlicePass#12345');
    const bob = await createInvitedUser(server, admin, 'bob_msg', 'BobPass#12345');
    const carol = await createInvitedUser(server, admin, 'carol_msg', 'CarolPass#1234');

    const a1 = (await registerDevice(alice.client, 'Alice-Device1', 2)).device;
    const a2 = (await registerDevice(alice.client, 'Alice-Device2', 2)).device;
    const b1 = (await registerDevice(bob.client, 'Bob-Device1', 2)).device;
    const b2 = (await registerDevice(bob.client, 'Bob-Device2', 2)).device;
    const c1 = (await registerDevice(carol.client, 'Carol-Device1', 2)).device;

    const cipherForB1 = 'ALICE-TO-BOB1-SECRET-CIPHERTEXT-001';
    const cipherForB2 = 'ALICE-TO-BOB2-SECRET-CIPHERTEXT-002';

    // 发送消息：为 Bob 的两个设备各生成一个信封；使用 senderDeviceId 对应的 sender 设备上下文
    const sendBody = {
      toUserId: bob.user.id,
      senderDeviceId: a1.id,
      burn: { mode: 'off' },
      retention: { mode: 'forever' },
      envelopes: [
        { recipientDeviceId: b1.id, olmType: 0, ciphertext: textB64(cipherForB1) },
        { recipientDeviceId: b2.id, olmType: 0, ciphertext: textB64(cipherForB2) },
      ],
      attachmentIds: [],
    };
    const unauthedSend = await server.client().request({
      method: 'POST',
      path: '/api/messages',
      body: sendBody,
      deviceId: a1.id,
    });
    expectErrorCode(unauthedSend, 401, 'UNAUTHORIZED');

    // 设备上下文不匹配（senderDeviceId 与 header 不一致）→ 403
    const mismatchSend = await alice.client.request({
      method: 'POST',
      path: '/api/messages',
      body: sendBody,
      deviceId: a2.id,
    });
    expectErrorCode(mismatchSend, 403, 'DEVICE_MISMATCH');

    const sent = await alice.client.request({
      method: 'POST',
      path: '/api/messages',
      body: sendBody,
      deviceId: a1.id,
    });
    expectStatus(sent, 201, 'POST /api/messages');
    const msg = sent.json.message;
    assertCond(msg.id, `发送响应缺少 message.id: ${sent.text}`);
    assertCond(msg.senderId === alice.user.id, `senderId 不符: ${msg.senderId}`);
    assertCond(msg.recipientId === bob.user.id, `recipientId 字段不符: ${msg.recipientId}`);
    assertCond(msg.status === 'active', `新消息 status 应为 active: ${msg.status}`);
    assertCond(!JSON.stringify(sent.json).includes('ALICE-TO-BOB'), 'POST 响应不应回显信封密文');
    log(`消息发送成功，id=${msg.id}`);

    // 收件设备查看：b1 只能看到自己的信封，b2 同理
    const b1List = await bob.client.request({
      method: 'GET',
      path: `/api/conversations/${alice.user.id}/messages`,
      deviceId: b1.id,
    });
    expectStatus(b1List, 200, 'Bob-b1 拉取会话消息');
    const b1Msg = b1List.json.messages.find((m) => m.id === msg.id);
    assertCond(b1Msg, 'Bob-b1 应当能看到发给 Bob 的消息');
    assertCond(b1Msg.direction === 'in', `b1 视角 direction 应为 in: ${b1Msg.direction}`);
    assertCond(b1Msg.envelope, 'b1 应有自己的信封');
    assertCond(
      Buffer.from(b1Msg.envelope.ciphertext, 'base64').toString('utf8') === cipherForB1,
      'b1 获取的密文与为其生成的信封不一致',
    );
    assertCond(
      !JSON.stringify(b1Msg).includes(Buffer.from(cipherForB2, 'utf8').toString('base64')),
      'b1 不应拿到发送给 b2 的密文',
    );

    const b2List = await bob.client.request({
      method: 'GET',
      path: `/api/conversations/${alice.user.id}/messages`,
      deviceId: b2.id,
    });
    expectStatus(b2List, 200, 'Bob-b2 拉取会话消息');
    const b2Msg = b2List.json.messages.find((m) => m.id === msg.id);
    assertCond(b2Msg?.envelope, 'b2 应有自己的信封');
    assertCond(
      Buffer.from(b2Msg.envelope.ciphertext, 'base64').toString('utf8') === cipherForB2,
      'b2 获取的密文与为其生成的信封不一致',
    );

    // 发送方设备（含其他设备）看不到任何信封密文
    const a1List = await alice.client.request({
      method: 'GET',
      path: `/api/conversations/${bob.user.id}/messages`,
      deviceId: a1.id,
    });
    expectStatus(a1List, 200, 'Alice-a1 拉取会话消息');
    const a1Msg = a1List.json.messages.find((m) => m.id === msg.id);
    assertCond(a1Msg, '发送方可看到自己发出的消息');
    assertCond(a1Msg.direction === 'out', `发送方 direction 应为 out: ${a1Msg.direction}`);
    assertCond(a1Msg.envelope === null, `发送方 envelope 应为 null: ${JSON.stringify(a1Msg.envelope)}`);

    const a2List = await alice.client.request({
      method: 'GET',
      path: `/api/conversations/${bob.user.id}/messages`,
      deviceId: a2.id,
    });
    expectStatus(a2List, 200, 'Alice-a2 拉取会话消息');
    const a2Msg = a2List.json.messages.find((m) => m.id === msg.id);
    assertCond(a2Msg, '发送方其他设备应能看到消息元数据');
    assertCond(a2Msg.envelope === null, `发送方其他设备 envelope 应为 null`);

    // 越权读取他人消息：Carol 读取 Alice<->Bob 或 Carol 尝试以 Bob 身份读取
    const cToAlice = await carol.client.request({
      method: 'GET',
      path: `/api/conversations/${alice.user.id}/messages`,
      deviceId: c1.id,
    });
    assertCond([200, 403, 404].includes(cToAlice.status), `Carol 拉取非己方会话状态码异常: ${cToAlice.status}`);
    const leaked = cToAlice.json?.messages?.find((m) => m.id === msg.id);
    assertCond(!leaked, 'Carol 不应读到 Alice<->Bob 的消息');
    // 若返回空列表也应确保无密文泄露
    assertCond(
      !cToAlice.text.includes(Buffer.from(cipherForB1, 'utf8').toString('base64')),
      'Carol 的响应中出现了他人密文',
    );

    const carolClaim = await carol.client.request({
      method: 'POST',
      path: `/api/messages/${msg.id}/reveal`,
      deviceId: c1.id,
    });
    assertCond([403, 404].includes(carolClaim.status), `非参与者 reveal 应 403/404，实际 ${carolClaim.status}`);
    log('多设备信封隔离、发送方无密文、越权读取隔离均通过');

    // 会话列表
    const aConvs = await alice.client.request({ method: 'GET', path: '/api/conversations' });
    expectStatus(aConvs, 200, 'GET /api/conversations (alice)');
    const convBob = aConvs.json.conversations.find((c) => c.peer.id === bob.user.id);
    assertCond(convBob && convBob.lastMessageAt, `Alice 会话列表缺少与 Bob 的会话: ${aConvs.text}`);
    const bConvs = await bob.client.request({ method: 'GET', path: '/api/conversations' });
    expectStatus(bConvs, 200);
    assertCond(bConvs.json.conversations.some((c) => c.peer.id === alice.user.id), 'Bob 会话列表缺少与 Alice 的会话');

    // 撤回：只有发送者可撤回；撤回后 status='recalled' 且信封不可取
    const bobRecall = await bob.client.request({
      method: 'DELETE',
      path: `/api/messages/${msg.id}`,
      deviceId: b1.id,
    });
    assertCond([403, 404].includes(bobRecall.status), `收件人撤回他人消息应被拒绝，实际 ${bobRecall.status}`);

    const recall = await alice.client.request({
      method: 'DELETE',
      path: `/api/messages/${msg.id}`,
      deviceId: a1.id,
    });
    expectStatus(recall, 204, '发送者撤回消息');

    const b1After = await bob.client.request({
      method: 'GET',
      path: `/api/conversations/${alice.user.id}/messages`,
      deviceId: b1.id,
    });
    expectStatus(b1After, 200);
    const recalledMsg = b1After.json.messages.find((m) => m.id === msg.id);
    assertCond(recalledMsg, '撤回后消息元数据仍应可见（status=recalled）');
    assertCond(recalledMsg.status === 'recalled', `撤回后 status 应为 recalled: ${recalledMsg.status}`);
    assertCond(recalledMsg.envelope === null, '撤回后 envelope 必须为 null');
    assertCond(recalledMsg.revealedAt == null, `撤回后 revealedAt 不应有值`);
    if (recalledMsg.recalledAt != null) {
      assertCond(!Number.isNaN(toMs(recalledMsg.recalledAt)), 'recalledAt 应为合法时间');
    }
    assertCond(!b1After.text.includes(cipherForB1), '撤回后仍然返回了原密文');
    log('撤回后 status=recalled 且信封不可取');
  },
};
