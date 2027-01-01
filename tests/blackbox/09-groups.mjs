import crypto from 'node:crypto';
import {
  ServerNotReadyError,
  assertCond,
  bootstrapAdmin,
  connectWs,
  createInvitedUser,
  expectErrorCode,
  expectStatus,
  registerDevice,
  sleep,
  textB64,
  toMs,
  waitForAnyWs,
} from './harness.mjs';

const BURN_ENV = { SEPRIL_BURN_GRACE_SECONDS: '1', SEPRIL_EXPIRY_SWEEP_MS: '200' };

function b64(text) {
  return textB64(text);
}

/** 群聊路由尚未挂载时给出明确“未就绪”诊断，而不是让后续断言报难以理解的错。 */
function assertGroupsImplemented(res, label) {
  if (res.status === 404) {
    throw new ServerNotReadyError(
      `群聊服务端契约未就绪：${label} 返回 HTTP 404（/api/groups 路由未挂载或尚未实现）。` +
        '请确认服务端已完成 CONTRACT 第 9 节（阶段 1b）实现并重新构建。',
      { code: 'GROUPS_NOT_IMPLEMENTED' },
    );
  }
  return res;
}

export default {
  name: '9. 群聊（CRUD/成员与上限/会话密钥信封/群消息/独立阅后即焚/撤回/附件/WS 事件）',
  env: {
    SEPRIL_MAX_GROUP_MEMBERS: '3',
    ...BURN_ENV,
  },
  async run({ server, log }) {
    const { admin } = await bootstrapAdmin(server);
    const alice = await createInvitedUser(server, admin, 'alice_grp', 'AlicePass#12345');
    const bob = await createInvitedUser(server, admin, 'bob_grp', 'BobPass#12345');
    const carol = await createInvitedUser(server, admin, 'carol_grp', 'CarolPass#1234');
    const dave = await createInvitedUser(server, admin, 'dave_grp', 'DavePass#12345');

    const a1 = (await registerDevice(alice.client, 'Alice-G-1', 2)).device;
    const b1 = (await registerDevice(bob.client, 'Bob-G-1', 2)).device;
    const c1 = (await registerDevice(carol.client, 'Carol-G-1', 2)).device;
    const d1 = (await registerDevice(dave.client, 'Dave-G-1', 2)).device;

    const wsList = [];
    async function openWs(client, label) {
      const ws = connectWs(server, { cookie: client.cookie });
      await ws.ready;
      wsList.push(ws);
      log(`WebSocket 已连接: ${label}`);
      return ws;
    }

    async function createGroup(client, body, label, probe = false) {
      const res = await client.request({ method: 'POST', path: '/api/groups', body });
      if (probe) assertGroupsImplemented(res, label || 'POST /api/groups');
      expectStatus(res, 201, label || '创建群');
      assertCond(res.json?.group?.id, `创建群响应缺少 group.id: ${res.text}`);
      return res.json.group;
    }

    async function getGroup(client, groupId, deviceId) {
      return client.request({
        method: 'GET',
        path: `/api/groups/${groupId}`,
        ...(deviceId ? { deviceId } : {}),
      });
    }

    async function listGroupMessages(client, groupId, deviceId) {
      const res = await client.request({
        method: 'GET',
        path: `/api/groups/${groupId}/messages`,
        deviceId,
      });
      expectStatus(res, 200, `拉取群消息历史 ${groupId}`);
      assertCond(Array.isArray(res.json?.messages), `群消息历史缺少 messages 数组: ${res.text}`);
      return res;
    }

    async function sendGroupMessage(client, groupId, deviceId, body, label = '发送群消息') {
      const res = await client.request({
        method: 'POST',
        path: `/api/groups/${groupId}/messages`,
        deviceId,
        body: { senderDeviceId: deviceId, ...body },
      });
      expectStatus(res, 201, label);
      assertCond(res.json?.message?.id, `发送群消息响应缺少 message.id: ${res.text}`);
      return res.json.message;
    }

    async function uploadAttachment(client, deviceId, label) {
      const blob = crypto.randomBytes(2048);
      const res = await client.request({
        method: 'POST',
        path: '/api/attachments',
        deviceId,
        headers: { 'Content-Type': 'application/octet-stream' },
        body: blob,
      });
      expectStatus(res, 201, `上传附件(${label})`);
      return { id: res.json.id, blob, label };
    }

    async function downloadAttachment(client, attachmentId, deviceId) {
      return client.request({
        method: 'GET',
        path: `/api/attachments/${attachmentId}`,
        ...(deviceId ? { deviceId } : {}),
      });
    }

    async function postSessionKeys(
      client,
      groupId,
      senderDeviceId,
      envelopes,
      deviceHeader = senderDeviceId,
    ) {
      return client.request({
        method: 'POST',
        path: `/api/groups/${groupId}/session-keys`,
        deviceId: deviceHeader,
        body: {
          senderDeviceId,
          sessionId: b64(`session-${crypto.randomBytes(4).toString('hex')}`),
          envelopes,
        },
      });
    }

    try {
      // ==================================================================
      // 1. 群创建/查询/成员列表（设备信息）/群名修改
      // ==================================================================
      const gMain = await createGroup(
        alice.client,
        { name: '核心测试群', memberIds: [bob.user.id] },
        'Alice 创建群（含 Bob）',
        true,
      );
      assertCond(gMain.ownerId === alice.user.id, `创建者应为 owner: ${gMain.ownerId}`);

      // 群创建接口已确认可达，列表失败按普通契约断言报告
      const listAlice = await alice.client.request({ method: 'GET', path: '/api/groups' });
      expectStatus(listAlice, 200, 'GET /api/groups (alice)');
      assertCond(
        listAlice.json.groups.some((g) => g.id === gMain.id && g.memberCount === 2),
        `Alice 群列表应包含新群且 memberCount=2: ${listAlice.text}`,
      );

      // 群接口已确认可达，后续失败均按真实断言/契约失败报告
      const gDave = await createGroup(dave.client, { name: 'Dave 的私群' }, 'Dave 建自己的群');
      const listAlice2 = await alice.client.request({ method: 'GET', path: '/api/groups' });
      expectStatus(listAlice2, 200);
      assertCond(
        !listAlice2.json.groups.some((g) => g.id === gDave.id),
        'GET /api/groups 不应返回自己不在的群',
      );

      const carolGet = await getGroup(carol.client, gMain.id);
      expectErrorCode(carolGet, 404, 'NOT_FOUND');
      log('群创建者为 owner、群列表仅含自己所在群、非成员 GET 群详情 404');

      // 成员列表含设备信息
      const detail = await getGroup(alice.client, gMain.id);
      expectStatus(detail, 200, 'GET /api/groups/:id (成员)');
      const gDetail = detail.json.group;
      assertCond(
        Array.isArray(gDetail.members) && gDetail.members.length === 2,
        'members 应含 2 人',
      );
      const bobMember = gDetail.members.find((m) => m.userId === bob.user.id);
      assertCond(
        bobMember && bobMember.role === 'member',
        `Bob 应为普通 member: ${JSON.stringify(bobMember)}`,
      );
      const aliceMember = gDetail.members.find((m) => m.userId === alice.user.id);
      assertCond(aliceMember?.role === 'owner', `Alice 应为 owner: ${JSON.stringify(aliceMember)}`);
      assertCond(
        Array.isArray(bobMember.devices) &&
          bobMember.devices.some((d) => d.id === b1.id && d.identityKey),
        `群成员列表应包含设备信息: ${JSON.stringify(bobMember)}`,
      );

      // 群名修改权限
      const patchBob = await bob.client.request({
        method: 'PATCH',
        path: `/api/groups/${gMain.id}`,
        body: { name: 'Bob 改名' },
      });
      assertCond(
        [403, 404].includes(patchBob.status),
        `普通成员改群名应被拒绝，实际 ${patchBob.status}`,
      );
      const patchCarol = await carol.client.request({
        method: 'PATCH',
        path: `/api/groups/${gMain.id}`,
        body: { name: 'Carol 改名' },
      });
      expectStatus(patchCarol, 404, '非成员改群名 404');
      const patchOwner = await alice.client.request({
        method: 'PATCH',
        path: `/api/groups/${gMain.id}`,
        body: { name: '核心测试群-已改名' },
      });
      expectStatus(patchOwner, 200, 'owner 改群名');
      const detailAfterRename = await getGroup(bob.client, gMain.id);
      expectStatus(detailAfterRename, 200);
      assertCond(detailAfterRename.json.group.name === '核心测试群-已改名', '群名修改未生效');
      log('成员列表含设备信息；改群名仅 owner 可用（普通成员 403/404，非成员 404）');

      // ==================================================================
      // 8（部分提前挂载）. 群事件 WS：group.updated
      // ==================================================================
      const bobWs = await openWs(bob.client, 'Bob');
      const carolWs = await openWs(carol.client, 'Carol');
      const aliceWs = await openWs(alice.client, 'Alice');
      const daveWs = await openWs(dave.client, 'Dave');

      const updMark = bobWs.mark();
      const patchNotify = await alice.client.request({
        method: 'PATCH',
        path: `/api/groups/${gMain.id}`,
        body: { name: 'WS 通知群名' },
      });
      expectStatus(patchNotify, 200);
      await bobWs.waitFor('group.updated', 5000, updMark);

      // ==================================================================
      // 2. 成员管理（SEPRIL_MAX_GROUP_MEMBERS=3）
      // ==================================================================
      // 非 owner 加人拒绝
      const addByBob = await bob.client.request({
        method: 'POST',
        path: `/api/groups/${gMain.id}/members`,
        body: { userIds: [carol.user.id] },
      });
      assertCond(
        [403, 404].includes(addByBob.status),
        `非 owner 加人应拒绝，实际 ${addByBob.status}`,
      );

      // owner 加 Carol → 3 人（达到上限）
      const addCarol = await alice.client.request({
        method: 'POST',
        path: `/api/groups/${gMain.id}/members`,
        body: { userIds: [carol.user.id] },
      });
      expectStatus(addCarol, 200, 'owner 加 Carol');
      // 再加 Dave → 超出上限 3 → 400 GROUP_LIMIT_EXCEEDED
      const addOver = await alice.client.request({
        method: 'POST',
        path: `/api/groups/${gMain.id}/members`,
        body: { userIds: [dave.user.id] },
      });
      expectErrorCode(addOver, 400, 'GROUP_LIMIT_EXCEEDED');
      log(`成员上限 SEPRIL_MAX_GROUP_MEMBERS=3 生效（超出返回 400 GROUP_LIMIT_EXCEEDED）`);

      // 给 Carol 可见的附件绑定群消息，随后移除 Carol，验证群/消息/会话密钥/附件全部 404
      const carolAtt = await uploadAttachment(alice.client, a1.id, '移除成员权限验证');
      const carolAttMsg = await sendGroupMessage(alice.client, gMain.id, a1.id, {
        sessionId: b64('megolm-sess-remove'),
        ciphertext: b64('GROUP-CIPHER-FOR-CAROL-REMOVE-CHECK'),
        burn: { mode: 'off' },
        retention: { mode: 'forever' },
        attachmentIds: [carolAtt.id],
      });
      const dlBeforeRemove = await downloadAttachment(carol.client, carolAtt.id, c1.id);
      expectStatus(dlBeforeRemove, 200, '移除前群成员可下载群附件');
      assertCond(dlBeforeRemove.body.equals(carolAtt.blob), '移除前下载附件字节不一致');

      const removeCarol = await alice.client.request({
        method: 'DELETE',
        path: `/api/groups/${gMain.id}/members/${carol.user.id}`,
      });
      expectStatus(removeCarol, [200, 204], 'owner 移除 Carol');

      expectStatus(await getGroup(carol.client, gMain.id, c1.id), 404, '被移除成员读群 404');
      expectStatus(
        await carol.client.request({
          method: 'GET',
          path: `/api/groups/${gMain.id}/messages`,
          deviceId: c1.id,
        }),
        404,
        '被移除成员读群消息 404',
      );
      expectStatus(
        await carol.client.request({
          method: 'GET',
          path: `/api/groups/${gMain.id}/session-keys`,
          deviceId: c1.id,
        }),
        404,
        '被移除成员读会话密钥 404',
      );
      expectStatus(
        await downloadAttachment(carol.client, carolAtt.id, c1.id),
        404,
        '被移除成员下载群附件 404',
      );
      // 非发送者（且已被移除）不可撤回该消息，应 404（不泄露群/消息存在性）
      const carolRecallRemoved = await carol.client.request({
        method: 'DELETE',
        path: `/api/groups/${gMain.id}/messages/${carolAttMsg.id}`,
        deviceId: c1.id,
      });
      expectStatus(carolRecallRemoved, 404, '被移除成员撤回群消息 404');

      // 成员主动退群（Bob 退群）
      const bobLeave = await bob.client.request({
        method: 'DELETE',
        path: `/api/groups/${gMain.id}/members/${bob.user.id}`,
      });
      expectStatus(bobLeave, [200, 204], 'Bob 主动退群');
      expectStatus(await getGroup(bob.client, gMain.id), 404, '退群后 Bob 读群 404');
      log('owner 移除成员、成员主动退群后，群/消息/会话密钥/附件访问均 404');

      // owner 退群自动转移给最早加入的剩余成员；最后一人退群群被删除
      const gTransfer = await createGroup(alice.client, {
        name: '转移测试群',
        memberIds: [bob.user.id],
      });
      const addCarolT = await alice.client.request({
        method: 'POST',
        path: `/api/groups/${gTransfer.id}/members`,
        body: { userIds: [carol.user.id] },
      });
      expectStatus(addCarolT, 200);
      const aliceLeaveT = await alice.client.request({
        method: 'DELETE',
        path: `/api/groups/${gTransfer.id}/members/${alice.user.id}`,
      });
      expectStatus(aliceLeaveT, 200, 'owner 退群转移');
      expectStatus(await getGroup(alice.client, gTransfer.id), 404, '转移后原 owner 非成员 404');
      const detailT = await getGroup(bob.client, gTransfer.id);
      expectStatus(detailT, 200);
      assertCond(
        detailT.json.group.ownerId === bob.user.id,
        `owner 应转移给最早加入的剩余成员 Bob，实际 ${detailT.json.group.ownerId}`,
      );

      const carolLeaveT = await carol.client.request({
        method: 'DELETE',
        path: `/api/groups/${gTransfer.id}/members/${carol.user.id}`,
      });
      expectStatus(carolLeaveT, [200, 204]);
      const lastLeaveT = await bob.client.request({
        method: 'DELETE',
        path: `/api/groups/${gTransfer.id}/members/${bob.user.id}`,
      });
      expectStatus(lastLeaveT, 204, '最后一人退群应 204 并删除群');
      expectStatus(await getGroup(bob.client, gTransfer.id), 404, '群删除后不可再查 404');
      // 群已空，group.deleted 至少应被任一相关在线连接（最后退群成员 Bob 的在线连接）收到；
      // 同时 Bob 也是刚离开的最后一名成员，若服务端只广播给“剩余成员”则放宽为记录诊断。
      let groupDeletedSeen = true;
      try {
        await waitForAnyWs([bobWs, aliceWs, carolWs, daveWs], 'group.deleted', 2500);
      } catch {
        groupDeletedSeen = false;
      }
      log(
        `owner 退群自动转移给最早加入成员、最后一人退群 204 且群不可查（group.deleted 广播: ${groupDeletedSeen ? '收到' : '未收到'}）`,
      );
      assertCond(groupDeletedSeen, '最后一人退群删群后，在线成员连接应收到 group.deleted 事件');

      // ==================================================================
      // 3. 群会话密钥分发（独立 3 人群）
      // ==================================================================
      const gKey = await createGroup(alice.client, {
        name: '密钥测试群',
        memberIds: [bob.user.id, carol.user.id],
      });

      // 非成员 POST/GET 拒绝；非自己设备作为 senderDeviceId 拒绝
      const davePostKey = await postSessionKeys(dave.client, gKey.id, d1.id, [
        { recipientDeviceId: b1.id, olmType: 0, ciphertext: b64('X') },
      ]);
      expectStatus(davePostKey, [403, 404], '非成员发会话密钥应 403/404');
      expectStatus(
        await dave.client.request({
          method: 'GET',
          path: `/api/groups/${gKey.id}/session-keys`,
          deviceId: d1.id,
        }),
        404,
        '非成员 GET 会话密钥 404',
      );

      const wrongDevPost = await postSessionKeys(alice.client, gKey.id, b1.id, [
        { recipientDeviceId: c1.id, olmType: 0, ciphertext: b64('BAD') },
      ]);
      expectStatus(wrongDevPost, [403, 404], 'senderDeviceId 非自己设备应 403/404');

      const keyCipherB = b64('MEGOLM-SESSION-KEY-ENVELOPE-FOR-B1');
      const keyCipherC = b64('MEGOLM-SESSION-KEY-ENVELOPE-FOR-C1');
      const skMark = bobWs.mark();
      const postSk = await postSessionKeys(alice.client, gKey.id, a1.id, [
        { recipientDeviceId: b1.id, olmType: 0, ciphertext: keyCipherB },
        { recipientDeviceId: c1.id, olmType: 1, ciphertext: keyCipherC },
      ]);
      expectStatus(postSk, 201, '成员设备提交群会话密钥信封');
      assertCond(
        postSk.json.stored === 2 || typeof postSk.json.stored === 'number',
        `stored 字段异常: ${postSk.text}`,
      );

      const bGetKeys = await bob.client.request({
        method: 'GET',
        path: `/api/groups/${gKey.id}/session-keys`,
        deviceId: b1.id,
      });
      expectStatus(bGetKeys, 200, 'Bob-b1 领取会话密钥');
      const bKeys = bGetKeys.json.sessionKeys || [];
      const forB1 = bKeys.find((k) => k.ciphertext === keyCipherB);
      assertCond(forB1, `b1 应领取到发给它的信封: ${bGetKeys.text}`);
      assertCond(forB1.senderDeviceId === a1.id, '信封 senderDeviceId 应与提交一致');
      assertCond(forB1.olmType === 0, '信封 olmType 应与提交一致');
      assertCond(!bKeys.some((k) => k.ciphertext === keyCipherC), 'b1 不应领取到发给 c1 的信封');

      // group.session_key 广播给目标设备所属用户且不含密文
      const skEvt = await bobWs.waitFor('group.session_key', 5000, skMark);
      assertCond(
        !skEvt._raw.includes(keyCipherB) && !skEvt._raw.includes(keyCipherC),
        'group.session_key 事件不得包含会话密钥密文',
      );
      log('群会话密钥信封按目标设备隔离、字段一致、非成员 404；group.session_key 广播不含密文');

      // 被移除成员不再能领取会话密钥（移除 Carol）
      const rmCarolK = await alice.client.request({
        method: 'DELETE',
        path: `/api/groups/${gKey.id}/members/${carol.user.id}`,
      });
      expectStatus(rmCarolK, [200, 204]);
      expectStatus(
        await carol.client.request({
          method: 'GET',
          path: `/api/groups/${gKey.id}/session-keys`,
          deviceId: c1.id,
        }),
        404,
        '被移除成员领取会话密钥 404',
      );

      // ==================================================================
      // 4. 群消息：发送/历史/密文字段一致/非成员 404/WS 不含密文/过期不返回
      // ==================================================================
      const gMsg = await createGroup(alice.client, {
        name: '消息测试群',
        memberIds: [bob.user.id],
      });

      const msgCipher = b64('GROUP-MSG-CIPHERTEXT-PAYLOAD-0001');
      const newMark = bobWs.mark();
      const m1 = await sendGroupMessage(alice.client, gMsg.id, a1.id, {
        sessionId: 'megolm-session-abc',
        ciphertext: msgCipher,
        burn: { mode: 'off' },
        retention: { mode: 'forever' },
        attachmentIds: [],
      });
      assertCond(!JSON.stringify(m1).includes(msgCipher), 'POST 响应不应回显群消息密文');

      const bobHist = await listGroupMessages(bob.client, gMsg.id, b1.id);
      const m1InHist = bobHist.json.messages.find((m) => m.id === m1.id);
      assertCond(m1InHist, '群成员 Bob 应读取到群消息历史');
      assertCond(m1InHist.ciphertext === msgCipher, '非阅后即焚群消息 ciphertext 应与提交一致');
      assertCond(m1InHist.sessionId === 'megolm-session-abc', 'sessionId 应与提交一致');
      assertCond(
        m1InHist.senderId === alice.user.id && m1InHist.groupId === gMsg.id,
        'senderId/groupId 字段不符',
      );

      const aliceHist = await listGroupMessages(alice.client, gMsg.id, a1.id);
      assertCond(
        aliceHist.json.messages.some((m) => m.id === m1.id),
        '发送者自己也可查群消息历史',
      );

      const carolGetMsg = await carol.client.request({
        method: 'GET',
        path: `/api/groups/${gMsg.id}/messages`,
        deviceId: c1.id,
      });
      expectErrorCode(carolGetMsg, 404, 'NOT_FOUND');
      const carolPostMsg = await sendGroupMessageExpectFail(carol.client, gMsg.id, c1.id);
      expectStatus(carolPostMsg, 404, '非成员发群消息 404');

      const newEvt = await bobWs.waitFor('group.message.new', 5000, newMark);
      assertCond(!newEvt._raw.includes(msgCipher), 'group.message.new 事件不得包含密文');
      assertCond(
        JSON.stringify(newEvt.data || {}).includes(m1.id),
        'group.message.new 事件应包含消息元数据 id',
      );
      log('群消息发送/成员历史读取密文字段一致、非成员 404、group.message.new 广播不含密文');

      // retention.duration 到期后不返回 + 附件级联删除
      const expAtt = await uploadAttachment(alice.client, a1.id, 'retention 到期群附件');
      const mExp = await sendGroupMessage(alice.client, gMsg.id, a1.id, {
        sessionId: 'megolm-session-exp',
        ciphertext: b64('GROUP-MSG-EXPIRING-CIPHERTEXT'),
        burn: { mode: 'off' },
        retention: { mode: 'duration', seconds: 2 },
        attachmentIds: [expAtt.id],
      });
      const expBefore = await listGroupMessages(bob.client, gMsg.id, b1.id);
      assertCond(
        expBefore.json.messages.some((m) => m.id === mExp.id),
        'retention 到期前群消息应可见',
      );
      const expMark = bobWs.mark();
      await sleep(2000 + Number(server.env.SEPRIL_EXPIRY_SWEEP_MS || 200) * 3 + 1800);
      const expAfter = await listGroupMessages(bob.client, gMsg.id, b1.id);
      assertCond(
        expAfter.json.messages.some(
          (m) => m.id === mExp.id && m.status === 'destroyed' && m.ciphertext === null,
        ),
        '群消息到期应留痕且不含密文',
      );
      expectStatus(
        await downloadAttachment(bob.client, expAtt.id, b1.id),
        404,
        'retention 过期后群附件 404',
      );
      await bobWs.waitFor('group.message.expired', 3000, expMark);
      log('retention 到期群消息留痕、附件 404，并收到 group.message.expired');

      // ==================================================================
      // 5. 群阅后即焚：按账号独立计时与销毁
      // ==================================================================
      const secAtt = await uploadAttachment(alice.client, a1.id, 'seconds 阅后即焚附件');
      const secMsg = await sendGroupMessage(alice.client, gMsg.id, a1.id, {
        sessionId: 'megolm-session-burn-sec',
        ciphertext: b64('GROUP-BURN-SECONDS-CIPHERTEXT'),
        burn: { mode: 'seconds', seconds: 2 },
        retention: { mode: 'forever' },
        attachmentIds: [secAtt.id],
      });
      const secHist0 = await listGroupMessages(bob.client, gMsg.id, b1.id);
      const secItem0 = secHist0.json.messages.find((m) => m.id === secMsg.id);
      assertCond(
        secItem0 && secItem0.ciphertext === null,
        `seconds 模式历史 ciphertext 应为 null: ${JSON.stringify(secItem0)}`,
      );
      assertCond(
        !secHist0.text.includes(b64('GROUP-BURN-SECONDS-CIPHERTEXT')),
        'seconds 历史响应泄露密文',
      );

      const revA = await alice.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${secMsg.id}/reveal`,
        deviceId: a1.id,
      });
      expectStatus(revA, 200, '首位成员 Alice reveal');
      assertCond(
        revA.json.ciphertext === b64('GROUP-BURN-SECONDS-CIPHERTEXT'),
        'reveal 返回 ciphertext 应与密文一致',
      );
      assertCond(revA.json.revealedAt, 'reveal 应返回 revealedAt');
      assertCond(revA.json.destroyAt, 'seconds 模式 reveal 应返回 destroyAt');
      assertCond(
        Math.abs(toMs(revA.json.destroyAt) - (toMs(revA.json.revealedAt) + 2000)) < 100,
        'destroyAt 应约为 revealedAt + 2000ms',
      );

      const prepB = await bob.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${secMsg.id}/prepare`,
        deviceId: b1.id,
      });
      expectStatus(prepB, 200);
      assertCond(
        prepB.json.revealedAt === null && prepB.json.destroyAt === null,
        '准备解密不能启动计时或继承他人计时',
      );
      const revB = await bob.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${secMsg.id}/reveal`,
        deviceId: b1.id,
      });
      expectStatus(revB, 200, '第二成员 Bob reveal');
      assertCond(
        toMs(revB.json.revealedAt) > toMs(revA.json.revealedAt),
        '第二人应有独立的开始时间',
      );
      assertCond(
        toMs(revB.json.destroyAt) === toMs(revB.json.revealedAt) + 2000,
        '第二人应有完整的阅读时间',
      );
      assertCond(revB.json.ciphertext === revA.json.ciphertext, '第二人 reveal 也应取得相同密文');

      const graceS = Number(server.env.SEPRIL_BURN_GRACE_SECONDS || 1);
      const burnExpMark = bobWs.mark();
      await sleep(2000 + graceS * 1000 + 200 * 3 + 2000);
      const revAfterGrace = await bob.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${secMsg.id}/reveal`,
        deviceId: b1.id,
      });
      assertCond(
        [404, 409].includes(revAfterGrace.status),
        `seconds 宽限到期后 reveal 应 409/404，实际 ${revAfterGrace.status}`,
      );
      if (revAfterGrace.status === 409) expectErrorCode(revAfterGrace, 409, 'MESSAGE_GONE');
      const secHistAfter = await listGroupMessages(bob.client, gMsg.id, b1.id);
      assertCond(
        secHistAfter.json.messages.some(
          (m) => m.id === secMsg.id && m.status === 'destroyed' && m.ciphertext === null,
        ),
        'seconds 到期后显示已销毁',
      );
      expectStatus(
        await downloadAttachment(bob.client, secAtt.id, b1.id),
        404,
        'seconds 强删后附件 404',
      );
      await bobWs.waitFor('group.message.expired', 3000, burnExpMark);
      log('群 seconds 阅后即焚独立计时，到期留痕并通知本人');

      const voMsg = await sendGroupMessage(alice.client, gMsg.id, a1.id, {
        sessionId: 'megolm-session-burn-vo',
        ciphertext: b64('GROUP-BURN-VIEW-ONCE-CIPHERTEXT'),
        burn: { mode: 'view_once' },
        retention: { mode: 'forever' },
        attachmentIds: [],
      });
      const voRevA = await alice.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${voMsg.id}/reveal`,
        deviceId: a1.id,
      });
      expectStatus(voRevA, 200, 'view_once 首位 reveal');
      assertCond(voRevA.json.destroyAt === null, 'view_once destroyAt 应为 null');
      const voDestroyBob = await bob.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${voMsg.id}/destroy`,
        deviceId: b1.id,
      });
      expectStatus(voDestroyBob, 204, '另一成员 destroy view_once');
      const voRevAfter = await bob.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${voMsg.id}/reveal`,
        deviceId: b1.id,
      });
      expectErrorCode(voRevAfter, 409, 'MESSAGE_GONE');
      const stillOpen = await alice.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${voMsg.id}/reveal`,
        deviceId: a1.id,
      });
      expectStatus(stillOpen, 200, 'Bob 销毁不影响 Alice');
      log('群 view_once 销毁只对本人生效');

      // view_once destroy 删除附件 blob
      const voAtt = await uploadAttachment(alice.client, a1.id, 'view_once 附件级联');
      const voAttMsg = await sendGroupMessage(alice.client, gMsg.id, a1.id, {
        sessionId: 'megolm-session-burn-vo-att',
        ciphertext: b64('GROUP-BURN-VIEW-ONCE-ATT-CIPHER'),
        burn: { mode: 'view_once' },
        retention: { mode: 'forever' },
        attachmentIds: [voAtt.id],
      });
      const voAttDestroy = await bob.client.request({
        method: 'POST',
        path: `/api/groups/${gMsg.id}/messages/${voAttMsg.id}/destroy`,
        deviceId: b1.id,
      });
      expectStatus(voAttDestroy, 204);
      expectStatus(
        await downloadAttachment(bob.client, voAtt.id, b1.id),
        404,
        'view_once destroy 后附件应 404',
      );

      // ==================================================================
      // 6. 群撤回：非发送者拒绝、发送者撤回删密文与附件、广播 group.message.recalled
      // ==================================================================
      const recAtt = await uploadAttachment(alice.client, a1.id, '撤回附件级联');
      const recCipher = b64('GROUP-RECALL-CIPHERTEXT-PAYLOAD');
      const recMsg = await sendGroupMessage(alice.client, gMsg.id, a1.id, {
        sessionId: 'megolm-session-recall',
        ciphertext: recCipher,
        burn: { mode: 'off' },
        retention: { mode: 'forever' },
        attachmentIds: [recAtt.id],
      });

      const recByBob = await bob.client.request({
        method: 'DELETE',
        path: `/api/groups/${gMsg.id}/messages/${recMsg.id}`,
        deviceId: b1.id,
      });
      expectStatus(recByBob, [403, 404], '非发送者撤回应被拒绝');

      const recMark = bobWs.mark();
      const recBySender = await alice.client.request({
        method: 'DELETE',
        path: `/api/groups/${gMsg.id}/messages/${recMsg.id}`,
        deviceId: a1.id,
      });
      expectStatus(recBySender, 204, '发送者撤回群消息');

      const histAfterRec = await listGroupMessages(bob.client, gMsg.id, b1.id);
      const recItem = histAfterRec.json.messages.find((m) => m.id === recMsg.id);
      assertCond(
        !recItem || recItem.status === 'recalled',
        `撤回后消息若保留应为 recalled: ${JSON.stringify(recItem)}`,
      );
      assertCond(!histAfterRec.text.includes(recCipher), '撤回后历史响应仍含密文');
      if (recItem) assertCond(recItem.ciphertext === null, '撤回后 ciphertext 应为 null');
      expectStatus(await downloadAttachment(bob.client, recAtt.id, b1.id), 404, '撤回后附件应 404');
      const recEvt = await bobWs.waitFor('group.message.recalled', 5000, recMark);
      assertCond(
        JSON.stringify(recEvt.data || {}).includes(recMsg.id),
        'group.message.recalled 应包含消息 id',
      );
      log('群撤回权限与级联删除密文/附件验证通过，广播 group.message.recalled');

      // 群附件基础校验：成员下载内容一致 + 非成员 404（用仍存在的 carolAtt 绑定在 gMain，当前 Carol 已退群）
      const dlNonMember = await downloadAttachment(dave.client, carolAtt.id, d1.id);
      expectStatus(dlNonMember, 404, '非群成员下载群附件 404');
      log('群附件鉴权补充：非群成员下载已绑定附件 404');
    } finally {
      await Promise.all(wsList.map((w) => w.close()));
    }
  },
};

async function sendGroupMessageExpectFail(client, groupId, deviceId) {
  return client.request({
    method: 'POST',
    path: `/api/groups/${groupId}/messages`,
    deviceId,
    body: {
      senderDeviceId: deviceId,
      sessionId: 'x',
      ciphertext: b64('UNAUTHORIZED-GROUP-MSG'),
      burn: { mode: 'off' },
      retention: { mode: 'forever' },
      attachmentIds: [],
    },
  });
}
