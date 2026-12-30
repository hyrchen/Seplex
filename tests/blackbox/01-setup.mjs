import fs from 'node:fs';
import {
  assertCond,
  expectErrorCode,
  expectStatus,
  sleep,
} from './harness.mjs';

export default {
  name: '1. 启动与初始化（healthz / setup-token / 单次初始化）',
  async run({ server, log }) {
    // 1. healthz
    const hz = await server.request({ method: 'GET', path: '/healthz' });
    expectStatus(hz, 200, 'GET /healthz');
    assertCond(hz.json?.status === 'ok', `healthz 响应应为 {status:'ok'}，实际: ${hz.text}`);
    log('healthz 返回 200 {status:"ok"}');

    // 2. setup-token 文件与日志
    const token = await server.readSetupToken(8000);
    assertCond(token.length >= 8, `setup token 长度异常: ${token}`);
    const tokenFile = server.setupTokenFilePath();
    assertCond(fs.existsSync(tokenFile), `初始化前缺少 setup-token.txt: ${tokenFile}`);
    const fileToken = fs.readFileSync(tokenFile, 'utf8').trim();
    assertCond(
      fileToken === token || token.includes(fileToken) || fileToken.includes(token),
      'setup-token.txt 内容与 stdout 中 Setup token 不一致',
    );
    assertCond(
      server.logs.stdout.includes('Setup token:'),
      'stdout 未包含 "Setup token: <token>"',
    );
    log('setup-token.txt 与 stdout Setup token 均存在且一致');

    // 3. 错误 token → 403 SETUP_TOKEN_INVALID
    const bad = await server.request({
      method: 'POST',
      path: '/api/setup/admin',
      body: { token: `${token}_wrong`, username: 'admin_user', password: 'AdminPass#2026xYz' },
    });
    expectErrorCode(bad, 403, 'SETUP_TOKEN_INVALID');
    log('错误 setup token 正确返回 403 SETUP_TOKEN_INVALID');

    // 4. 正确 setup → 201 + Cookie，随后 token 文件被删除
    const admin = server.client();
    const password = 'AdminPass#2026xYz';
    const ok = await admin.request({
      method: 'POST',
      path: '/api/setup/admin',
      body: { token, username: 'admin_user', password },
    });
    expectStatus(ok, 201, 'POST /api/setup/admin');
    assertCond(ok.json.user?.role === 'admin', `创建的用户角色应为 admin: ${ok.text}`);
    assertCond(admin.cookie.startsWith('sepril_session='), 'setup 成功应下发 sepril_session Cookie');

    let fileDeleted = false;
    for (let i = 0; i < 20; i++) {
      if (!fs.existsSync(tokenFile)) {
        fileDeleted = true;
        break;
      }
      await sleep(100);
    }
    assertCond(fileDeleted, '初始化成功后 setup-token.txt 未删除');
    log('管理员初始化成功，setup-token.txt 已删除');

    // 5. 二次 setup → 409 SETUP_COMPLETED
    const again = await server.request({
      method: 'POST',
      path: '/api/setup/admin',
      body: { token, username: 'other_admin', password: 'AnotherPass#123' },
    });
    expectErrorCode(again, 409, 'SETUP_COMPLETED');
    log('二次初始化正确返回 409 SETUP_COMPLETED');

    // 6. 重启后不再输出 setup token，且原管理员账号仍在
    await server.restart();
    await sleep(500); // 留出潜在异步打印窗口
    assertCond(
      !server.logs.stdout.includes('Setup token:'),
      `重启后 stdout 仍打印了 Setup token: ${server.logs.stdout.slice(-400)}`,
    );
    assertCond(!fs.existsSync(tokenFile), '重启后 setup-token.txt 不应重新生成');
    const login = await server.client().request({
      method: 'POST',
      path: '/api/auth/login',
      body: { username: 'admin_user', password },
    });
    expectStatus(login, 200, '重启后管理员登录');
    log('重启后未再输出 Setup token，管理员数据持久化正常');
  },
};
