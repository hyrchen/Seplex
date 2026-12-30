import {
  assertCond,
  bootstrapAdmin,
  createInvitedUser,
  expectStatus,
  getServerLogs,
  registerDevice,
  sleep,
  textB64,
} from './harness.mjs';

export default {
  name: '8. 安全响应头与日志脱敏',
  async run({ server, log }) {
    // ---------- 安全响应头（/healthz 响应）----------
    const hz = await server.request({ method: 'GET', path: '/healthz' });
    expectStatus(hz, 200, 'GET /healthz');

    const h = hz.headers;
    const csp = String(h['content-security-policy'] || '');
    const cspTokens = [
      "default-src 'self'",
      "script-src 'self' 'wasm-unsafe-eval'",
      "style-src 'self' 'unsafe-inline'",
      "img-src 'self' data: blob:",
      "media-src 'self' blob:",
      "connect-src 'self' ws: wss:",
      "font-src 'self'",
      "object-src 'none'",
      "base-uri 'self'",
      "frame-ancestors 'none'",
      "form-action 'self'",
    ];
    assertCond(csp.length > 0, '缺少 Content-Security-Policy 响应头');
    for (const token of cspTokens) {
      assertCond(csp.includes(token), `CSP 缺少指令 ${token}，实际: ${csp}`);
    }
    assertCond(h['x-content-type-options'] === 'nosniff', `X-Content-Type-Options 应为 nosniff: ${h['x-content-type-options']}`);
    assertCond(h['x-frame-options'] === 'DENY', `X-Frame-Options 应为 DENY: ${h['x-frame-options']}`);
    assertCond(h['referrer-policy'] === 'no-referrer', `Referrer-Policy 应为 no-referrer: ${h['referrer-policy']}`);
    const permPolicy = String(h['permissions-policy'] || '');
    assertCond(
      permPolicy.includes('camera=()') && permPolicy.includes('microphone=()') && permPolicy.includes('geolocation=()'),
      `Permissions-Policy 不完整: ${permPolicy}`,
    );
    if (server.tls === 'on') {
      assertCond(
        String(h['strict-transport-security'] || '').includes('max-age='),
        `TLS 开启时应返回 Strict-Transport-Security: ${h['strict-transport-security']}`,
      );
    }
    log('CSP 与安全响应头检查通过');

    // ---------- 日志脱敏 ----------
    const secretPassword = 'SuperSecretPassword#987654';
    const wrongPassword = 'WrongPassword#Marker-555';
    const secretCipherB64 = textB64('TOP-SECRET-CIPHERTEXT-MARKER-XYZ-42');
    const oldBootstrapToken = await server.readSetupToken();

    // 首次初始化（管理员密码使用可识别标记）
    const { admin } = await bootstrapAdmin(server, { password: secretPassword });
    const bob = await createInvitedUser(server, admin, 'bob_log', 'BobLogPass#123456');
    const a1 = (await registerDevice(admin, 'Alice-Log-1', 2)).device;
    const b1 = (await registerDevice(bob.client, 'Bob-Log-1', 2)).device;

    // 发送包含可识别密文的普通消息 + 没问题
    const send = await admin.request({
      method: 'POST',
      path: '/api/messages',
      body: {
        toUserId: bob.user.id,
        senderDeviceId: a1.id,
        burn: { mode: 'off' },
        retention: { mode: 'forever' },
        envelopes: [{ recipientDeviceId: b1.id, olmType: 0, ciphertext: secretCipherB64 }],
        attachmentIds: [],
      },
      deviceId: a1.id,
    });
    expectStatus(send, 201, '日志脱敏场景发送消息');

    // 触发成功登录与失败登录（密码标记出现在请求体）
    const loginOk = await server.client().request({
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'admin_user', password: secretPassword },
    });
    expectStatus(loginOk, 200, '日志脱敏场景登录');
    const loginBad = await server.client().request({
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'admin_user', password: wrongPassword },
    });
    expectStatus(loginBad, 401, '日志脱敏场景错误登录');

    // 一次非法信封发送（请求体中包含明文密文标记），触发校验错误路径
    await admin.request({
      method: 'POST',
      path: '/api/messages',
      body: {
        toUserId: bob.user.id,
        senderDeviceId: a1.id,
        burn: { mode: 'off' },
        retention: { mode: 'forever' },
        envelopes: [{ recipientDeviceId: b1.id, olmType: 0, ciphertext: 'NOT__BASE64__MARKER' }],
        attachmentIds: [],
      },
      deviceId: a1.id,
    });

    await sleep(600);
    const logs = getServerLogs(server);
    const combined = logs.combined;
    log(`日志摘录: ${combined.slice(-800)}`);

    assertCond(!combined.includes(secretPassword), '服务端日志泄露了管理员密码');
    assertCond(!combined.includes(wrongPassword), '服务端日志泄露了错误尝试的密码');
    assertCond(!combined.includes('TOP-SECRET-CIPHERTEXT-MARKER'), '服务端日志泄露了密文明文标记');
    assertCond(!combined.includes(secretCipherB64), '服务端日志泄露了 base64 信封密文');
    assertCond(!combined.includes('NOT__BASE64__MARKER'), '服务端日志泄露了非法请求体中的密文标记');
    assertCond(!combined.includes('sepril_session='), '服务端日志泄露了会话 Cookie');
    if (oldBootstrapToken && oldBootstrapToken.length >= 8) {
      // 契约允许首次启动时在 stdout 打印一行 "Setup token: <token>"；除该行外不得出现 token 明文
      const nonBanner = combined
        .split(/\r?\n/)
        .filter((line) => !line.includes('Setup token:'))
        .join('\n');
      assertCond(!nonBanner.includes(oldBootstrapToken), '服务端日志在其他位置泄露了 setup token 明文');
    }
    log('服务端日志未包含密码、密文、Cookie 或 bootstrap token 明文');
  },
};
