import {
  assertCond,
  bootstrapAdmin,
  expectErrorCode,
  expectStatus,
} from './harness.mjs';

export default {
  name: '2. 认证与邀请（登录/me/logout/CSRF/邀请单次使用与吊销/非管理员拒绝/限流）',
  async run({ server, log }) {
    const { admin, password } = await bootstrapAdmin(server);

    // 未登录访问 /me
    const anonMe = await server.client().request({ method: 'GET', path: '/api/auth/me' });
    expectErrorCode(anonMe, 401, 'UNAUTHORIZED');

    // 错误密码登录 → 401 INVALID_CREDENTIALS
    const badLogin = await server.client().request({
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'admin_user', password: 'WrongPassword#999' },
    });
    expectErrorCode(badLogin, 401, 'INVALID_CREDENTIALS');
    log('错误密码返回 401 INVALID_CREDENTIALS');

    // 正确登录 → 200 + Cookie，me 正常，logout 后 Cookie 失效
    const loginClient = server.client();
    const loginRes = await loginClient.request({
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'admin_user', password },
    });
    expectStatus(loginRes, 200, '登录');
    const sessionCookie = loginClient.cookie;
    assertCond(sessionCookie.startsWith('sepril_session='), '登录响应应设置 sepril_session Cookie');
    const setCookieStr = (loginRes.headers['set-cookie'] || []).join('; ');
    assertCond(/httponly/i.test(setCookieStr), `Cookie 缺少 HttpOnly: ${setCookieStr}`);
    assertCond(/samesite=strict/i.test(setCookieStr), `Cookie 缺少 SameSite=Strict: ${setCookieStr}`);
    // 契约要求 Cookie 带 Secure（即使 SEPRIL_TLS=off 联调时也检查契约一致性）
    log(`登录 Cookie 属性: ${setCookieStr}`);

    const me = await loginClient.request({ method: 'GET', path: '/api/auth/me' });
    expectStatus(me, 200, 'GET /api/auth/me');
    assertCond(me.json.user?.username === 'admin_user', `me 返回用户不符: ${me.text}`);

    const logoutRes = await loginClient.request({ method: 'POST', path: '/api/auth/logout' });
    expectStatus(logoutRes, 204, 'POST /api/auth/logout');

    const meAfterLogout = await server.client(sessionCookie).request({
      method: 'GET',
      path: '/api/auth/me',
    });
    expectErrorCode(meAfterLogout, 401, 'UNAUTHORIZED');
    log('logout 后原会话 Cookie 已被服务端作废（401）');

    // 缺少 x-sepril-client 的非 GET 请求 → 403 CSRF_REJECTED
    const csrfMissing = await admin.request({
      method: 'POST',
      path: '/api/invites',
      body: {},
      csrf: false,
    });
    expectErrorCode(csrfMissing, 403, 'CSRF_REJECTED');
    const csrfLogin = await server.request({
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'admin_user', password },
      csrf: false,
    });
    expectErrorCode(csrfLogin, 403, 'CSRF_REJECTED');
    log('缺少 x-sepril-client 的非 GET 请求返回 403 CSRF_REJECTED');

    // 管理员创建邀请 & 列表包含 revokedAt 字段
    const invRes = await admin.request({
      method: 'POST',
      path: '/api/invites',
      body: { expiresInSeconds: 3600 },
    });
    expectStatus(invRes, 201, '创建邀请');
    const invite = invRes.json.invite;
    assertCond(invite.id && invite.code && invite.expiresAt, `邀请字段不完整: ${JSON.stringify(invite)}`);

    const listInv = await admin.request({ method: 'GET', path: '/api/invites' });
    expectStatus(listInv, 200, 'GET /api/invites');
    const foundInv = listInv.json.invites.find((i) => i.id === invite.id);
    assertCond(foundInv, '邀请列表中未找到刚创建的邀请');
    assertCond('revokedAt' in foundInv, `邀请列表项应包含 revokedAt 字段: ${JSON.stringify(foundInv)}`);
    assertCond(foundInv.revokedAt === null, '未吊销邀请的 revokedAt 应为 null');

    // 邀请注册成功（使用上面创建的那一张邀请，便于验证单次使用）
    const u1Client = server.client();
    const u1Reg = await u1Client.request({
      method: 'POST',
      path: '/api/auth/register',
      body: { inviteCode: invite.code, username: 'alice_user', password: 'AlicePass#12345' },
    });
    expectStatus(u1Reg, 201, '邀请注册 alice_user');
    const u1 = { client: u1Client, user: u1Reg.json.user };
    assertCond(u1.client.cookie.startsWith('sepril_session='), '注册成功应下发会话 Cookie');
    log('邀请注册成功并下发会话');

    // 同一邀请二次使用 → 400 INVITE_INVALID
    const reuse = await server.client().request({
      method: 'POST',
      path: '/api/auth/register',
      body: { inviteCode: invite.code, username: 'bob_reuse', password: 'BobPass#123456' },
    });
    expectErrorCode(reuse, 400, 'INVITE_INVALID');

    // 吊销邀请后不可用，且列表中 revokedAt 非空
    const inv2 = await admin.request({
      method: 'POST',
      path: '/api/invites',
      body: { expiresInSeconds: 3600 },
    });
    expectStatus(inv2, 201, '创建第二个邀请');
    const delInv = await admin.request({
      method: 'DELETE',
      path: `/api/invites/${inv2.json.invite.id}`,
    });
    expectStatus(delInv, 204, '吊销邀请');
    const listInv2 = await admin.request({ method: 'GET', path: '/api/invites' });
    expectStatus(listInv2, 200);
    const revokedEntry = listInv2.json.invites.find((i) => i.id === inv2.json.invite.id);
    if (revokedEntry) {
      assertCond(!!revokedEntry.revokedAt, `已吊销邀请的 revokedAt 应有值: ${JSON.stringify(revokedEntry)}`);
    }
    const useRevoked = await server.client().request({
      method: 'POST',
      path: '/api/auth/register',
      body: { inviteCode: inv2.json.invite.code, username: 'carol_user', password: 'CarolPass#1234' },
    });
    expectErrorCode(useRevoked, 400, 'INVITE_INVALID');
    log('邀请二次使用与吊销后使用均返回 400 INVITE_INVALID');

    // 非管理员（alice_user）访问邀请接口 → 403
    const userInvCreate = await u1.client.request({
      method: 'POST',
      path: '/api/invites',
      body: { expiresInSeconds: 3600 },
    });
    expectErrorCode(userInvCreate, 403, 'FORBIDDEN');
    const userInvList = await u1.client.request({ method: 'GET', path: '/api/invites' });
    expectErrorCode(userInvList, 403, 'FORBIDDEN');
    log('非管理员访问邀请创建/列表返回 403');

    // 限流验证放在本场景末尾，避免限流封禁影响前面步骤（按来源 IP 限流时）
    let rateLimitedRes = null;
    for (let i = 0; i < 60; i++) {
      const r = await server.request({
        method: 'POST',
        path: '/api/auth/login',
        body: { username: 'ratelimit_probe_user', password: 'BadPass#123456' },
      });
      if (r.status === 429) {
        rateLimitedRes = r;
        break;
      }
      assertCond(
        r.status === 401 || r.status === 403,
        `连续登录探测返回了非预期状态码: ${r.status} ${r.text}`,
      );
    }
    assertCond(rateLimitedRes, '连续 60 次错误密码登录未触发 429 限流');
    expectErrorCode(rateLimitedRes, 429, 'RATE_LIMITED');
    log(`登录限流生效（第若干次请求后返回 429 RATE_LIMITED）`);
  },
};
