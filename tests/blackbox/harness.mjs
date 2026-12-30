import { spawn, spawnSync } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import https from 'node:https';
import net from 'node:net';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const __dirname = path.dirname(fileURLToPath(import.meta.url));
export const REPO_ROOT = path.resolve(__dirname, '../..');
export const DEFAULT_SERVER_ENTRY = path.join(REPO_ROOT, 'apps', 'server', 'dist', 'index.js');

/** 服务端未就绪/构建产物缺失/启动失败专用错误，供 run.mjs 给出明确诊断。 */
export class ServerNotReadyError extends Error {
  constructor(message, details = {}) {
    super(message);
    this.name = 'ServerNotReadyError';
    Object.assign(this, details);
  }
}

export function sleep(ms) {
  return new Promise((resolve) => setTimeout(resolve, ms));
}

/** 获取 127.0.0.1 上的空闲端口。 */
export function findFreePort() {
  return new Promise((resolve, reject) => {
    const srv = net.createServer();
    srv.unref();
    srv.once('error', reject);
    srv.listen(0, '127.0.0.1', () => {
      const port = srv.address().port;
      srv.close(() => resolve(port));
    });
  });
}

/** 将 number / epoch 秒 / epoch 毫秒 / ISO 字符串统一转为毫秒时间戳。 */
export function toMs(value) {
  if (value === null || value === undefined) return NaN;
  if (typeof value === 'number') return value < 1e11 ? value * 1000 : value;
  if (typeof value === 'string' && /^\d+$/.test(value)) return toMs(Number(value));
  return new Date(value).getTime();
}

/** 生成 32 字节 base64 公钥/密钥。 */
export function randomB64(bytes = 32) {
  return crypto.randomBytes(bytes).toString('base64');
}

export function textB64(text) {
  return Buffer.from(text, 'utf8').toString('base64');
}

/**
 * 发送 HTTP(S) 请求（仅访问 127.0.0.1）。
 * 非 GET/HEAD 默认自动附带 x-sepril-client: web（可通过 csrf: false 关闭）。
 */
export function rawRequest(server, options = {}) {
  const {
    method = 'GET',
    path: reqPath = '/',
    body,
    headers = {},
    cookie,
    deviceId,
    csrf,
    timeoutMs = 15000,
  } = options;

  const useTls = server.tls === 'on';
  const mod = useTls ? https : http;
  const reqHeaders = { ...headers };
  const lowerKeys = new Set(Object.keys(reqHeaders).map((k) => k.toLowerCase()));

  let payload = null;
  if (body !== undefined && body !== null) {
    if (Buffer.isBuffer(body)) {
      payload = body;
    } else if (typeof body === 'string') {
      payload = Buffer.from(body, 'utf8');
    } else {
      payload = Buffer.from(JSON.stringify(body), 'utf8');
      if (!lowerKeys.has('content-type')) reqHeaders['Content-Type'] = 'application/json';
    }
    if (!lowerKeys.has('content-length')) {
      reqHeaders['Content-Length'] = String(payload.length);
    }
  }

  const needCsrf = csrf !== undefined ? csrf : !['GET', 'HEAD'].includes(method.toUpperCase());
  if (needCsrf && !lowerKeys.has('x-sepril-client')) {
    reqHeaders['x-sepril-client'] = 'web';
  }
  const effectiveCookie = cookie !== undefined ? cookie : undefined;
  if (effectiveCookie && !lowerKeys.has('cookie')) reqHeaders['Cookie'] = effectiveCookie;
  if (deviceId && !lowerKeys.has('x-sepril-device-id')) {
    reqHeaders['x-sepril-device-id'] = deviceId;
  }
  if (!lowerKeys.has('connection')) reqHeaders['Connection'] = 'close';

  return new Promise((resolve, reject) => {
    const req = mod.request(
      {
        host: '127.0.0.1',
        port: server.port,
        method: method.toUpperCase(),
        path: reqPath,
        headers: reqHeaders,
        rejectUnauthorized: false,
        timeout: timeoutMs,
      },
      (res) => {
        const chunks = [];
        res.on('data', (c) => chunks.push(c));
        res.on('end', () => {
          const buf = Buffer.concat(chunks);
          const text = buf.toString('utf8');
          let json;
          const ct = String(res.headers['content-type'] || '');
          if (ct.includes('application/json') || (text.startsWith('{') || text.startsWith('['))) {
            try {
              json = JSON.parse(text);
            } catch {
              json = undefined;
            }
          }
          resolve({
            status: res.statusCode || 0,
            headers: res.headers,
            body: buf,
            text,
            json,
          });
        });
      },
    );
    req.on('timeout', () => {
      req.destroy(new Error(`请求超时: ${method} ${reqPath}`));
    });
    req.on('error', reject);
    if (payload) req.write(payload);
    req.end();
  });
}

/** 会话客户端：自动维护 sepril_session Cookie 与可选默认设备 ID。 */
export function createClient(server, initialCookie = '') {
  const state = {
    cookie: initialCookie,
    deviceId: undefined,
    async request(options = {}) {
      const cookie = options.cookie !== undefined ? options.cookie : state.cookie || undefined;
      const deviceId = options.deviceId !== undefined ? options.deviceId : state.deviceId;
      const res = await rawRequest(server, { ...options, cookie, deviceId });
      const setCookies = res.headers['set-cookie'];
      if (setCookies) {
        for (const sc of setCookies) {
          const m = String(sc).match(/^sepril_session=([^;]*)/);
          if (m) {
            const maxAgeZero = /max-age=0/i.test(sc);
            if (!m[1] || maxAgeZero) {
              state.cookie = '';
            } else {
              state.cookie = `sepril_session=${m[1]}`;
            }
          }
        }
      }
      return res;
    },
  };
  return state;
}

export function clientGet(client, path, opts = {}) {
  return client.request({ ...opts, method: 'GET', path });
}
export function clientPost(client, path, body, opts = {}) {
  return client.request({ ...opts, method: 'POST', path, body });
}
export function clientDelete(client, path, opts = {}) {
  return client.request({ ...opts, method: 'DELETE', path });
}

export function expectStatus(res, expected, label = '') {
  const list = Array.isArray(expected) ? expected : [expected];
  if (!list.includes(res.status)) {
    const prefix = label ? `${label}: ` : '';
    throw new Error(
      `${prefix}期望 HTTP 状态 ${list.join(' 或 ')}，实际 ${res.status}，响应体: ${res.text.slice(0, 500)}`,
    );
  }
  return res;
}

export function expectErrorCode(res, status, code) {
  expectStatus(res, status, `错误码 ${code}`);
  const actual = res.json?.error?.code;
  if (code && actual !== code) {
    throw new Error(
      `期望错误码 ${code}，实际 ${actual}（HTTP ${res.status}，完整响应: ${res.text.slice(0, 500)}）`,
    );
  }
  if (!res.json?.error?.message || typeof res.json.error.message !== 'string') {
    throw new Error(`错误响应缺少 error.message 字段: ${res.text.slice(0, 300)}`);
  }
  return res;
}

export function assertCond(cond, message) {
  if (!cond) throw new Error(message || '断言失败');
}

/** 启动子进程并管理其生命周期。 */
async function spawnServerProcess(handle, extraEnv = {}) {
  const entry = handle.entry;
  const env = {
    ...process.env,
    SEPRIL_HOST: '127.0.0.1',
    SEPRIL_PORT: String(handle.port),
    SEPRIL_DATA_DIR: handle.dataDir,
    SEPRIL_TLS: handle.tls,
    ...handle.env,
    ...extraEnv,
  };
  // 避免彩色控制码及 NO_COLOR/FORCE_COLOR 冲突警告干扰日志断言
  delete env.NO_COLOR;
  env.FORCE_COLOR = '0';

  handle._logChunks = [];
  handle._stdoutChunks = [];
  handle._stderrChunks = [];
  handle._spawnError = null;

  const child = spawn(process.execPath, [entry], {
    cwd: REPO_ROOT,
    env,
    stdio: ['ignore', 'pipe', 'pipe'],
    windowsHide: true,
  });
  handle.child = child;
  child.stdout.on('data', (d) => {
    const s = d.toString('utf8');
    handle._stdoutChunks.push(s);
    handle._logChunks.push(s);
  });
  child.stderr.on('data', (d) => {
    const s = d.toString('utf8');
    handle._stderrChunks.push(s);
    handle._logChunks.push(s);
  });
  child.on('error', (err) => {
    handle._spawnError = err;
  });

  const exited = new Promise((resolve) => {
    if (child.exitCode !== null) resolve(child.exitCode);
    else child.once('exit', (code, signal) => resolve(code ?? signal ?? 1));
  });
  handle._exitPromise = exited;
  return child;
}

export function getServerLogs(handle) {
  return {
    stdout: handle._stdoutChunks.join(''),
    stderr: handle._stderrChunks.join(''),
    combined: handle._logChunks.join(''),
  };
}

export async function stopProcess(handle, timeoutMs = 4000) {
  const child = handle.child;
  if (!child || child.exitCode !== null) return;
  try {
    child.kill('SIGTERM');
  } catch {
    // 忽略已退出进程的信号错误
  }
  const timer = sleep(timeoutMs).then(() => 'timeout');
  const winner = await Promise.race([handle._exitPromise, timer]);
  if (winner === 'timeout') {
    if (process.platform === 'win32') {
      spawnSync('taskkill', ['/PID', String(child.pid), '/T', '/F'], { stdio: 'ignore' });
    } else {
      try {
        process.kill(-child.pid, 'SIGKILL');
      } catch {
        try {
          child.kill('SIGKILL');
        } catch {
          // ignore
        }
      }
    }
    await Promise.race([handle._exitPromise, sleep(3000)]);
  }
}

export async function waitHealthz(server, timeoutMs = 20000) {
  const deadline = Date.now() + timeoutMs;
  let lastErr = null;
  while (Date.now() < deadline) {
    if (server._spawnError) {
      throw new ServerNotReadyError(`服务端子进程 spawn 失败: ${server._spawnError.message}`);
    }
    if (server.child.exitCode !== null) {
      const logs = getServerLogs(server);
      throw new ServerNotReadyError(
        `服务端在就绪前退出（exitCode=${server.child.exitCode}）。`,
        { logs },
      );
    }
    try {
      const res = await rawRequest(server, { method: 'GET', path: '/healthz', timeoutMs: 2000 });
      if (res.status === 200) return res;
      lastErr = new Error(`healthz 返回 HTTP ${res.status}`);
    } catch (err) {
      lastErr = err;
    }
    await sleep(200);
  }
  const logs = getServerLogs(server);
  throw new ServerNotReadyError(
    `等待 ${timeoutMs}ms 后 /healthz 仍不可达（最后错误: ${lastErr?.message || '未知'}）。`,
    { logs },
  );
}

/**
 * 启动被测服务实例（默认 apps/server/dist/index.js）。
 * 每个实例使用独立临时 SEPRIL_DATA_DIR 与随机空闲端口。
 */
export async function startServer(options = {}) {
  const {
    entry = process.env.SEPRIL_SERVER_ENTRY || DEFAULT_SERVER_ENTRY,
    tls = process.env.SEPRIL_TEST_TLS || 'off',
    env = {},
    startupTimeoutMs = 20000,
    keepDataOnCleanup = false,
  } = options;

  if (!fs.existsSync(entry)) {
    throw new ServerNotReadyError(
      `未找到服务端入口文件: ${entry}\n` +
        '请先完成服务端构建（例如执行 npm run build），或通过 --server <入口路径> / 环境变量 SEPRIL_SERVER_ENTRY 指定已构建入口。',
    );
  }
  if (!['off', 'on'].includes(tls)) {
    throw new Error(`SEPRIL_TLS 仅支持 off 或 on，收到: ${tls}`);
  }

  const dataDir = fs.mkdtempSync(path.join(os.tmpdir(), 'sepril-bb-'));
  const port = await findFreePort();
  const server = {
    entry: path.resolve(entry),
    port,
    tls,
    dataDir,
    env: { ...env },
    keepDataOnCleanup,
    child: null,
    get baseUrl() {
      return `${this.tls === 'on' ? 'https' : 'http'}://127.0.0.1:${this.port}`;
    },
    get logs() {
      return getServerLogs(this);
    },
    request(opts = {}) {
      return rawRequest(this, opts);
    },
    client: () => createClient(server),
    async readSetupToken(timeoutMs = 5000) {
      const file = path.join(this.dataDir, 'setup-token.txt');
      const deadline = Date.now() + timeoutMs;
      while (Date.now() < deadline) {
        try {
          const content = fs.readFileSync(file, 'utf8').trim();
          if (content) return content;
        } catch {
          // 文件尚未生成或已被读取删除，继续重试
        }
        const m = this.logs.stdout.match(/Setup token:\s*([^\s]+)/);
        if (m) return m[1];
        if (this.child.exitCode !== null) break;
        await sleep(100);
      }
      const m = this.logs.stdout.match(/Setup token:\s*([^\s]+)/);
      if (m) return m[1];
      throw new Error(`在 ${timeoutMs}ms 内未能从 setup-token.txt 或 stdout 获取 Setup token`);
    },
    setupTokenFilePath() {
      return path.join(this.dataDir, 'setup-token.txt');
    },
    async restart(extraEnv = {}) {
      await stopProcess(this);
      if (extraEnv && Object.keys(extraEnv).length > 0) {
        this.env = { ...this.env, ...extraEnv };
      }
      await spawnServerProcess(this);
      await waitHealthz(this, startupTimeoutMs);
      return this;
    },
    async stop() {
      await stopProcess(this);
    },
    async cleanup() {
      await stopProcess(this);
      if (!this.keepDataOnCleanup) {
        try {
          fs.rmSync(this.dataDir, { recursive: true, force: true, maxRetries: 12, retryDelay: 200 });
        } catch (err) {
          // 清理失败不掩盖测试结果，仅记录到 stderr
          console.error(`[清理警告] 无法删除临时数据目录 ${this.dataDir}: ${err.message}`);
        }
      }
    },
  };

  await spawnServerProcess(server);
  try {
    await waitHealthz(server, startupTimeoutMs);
  } catch (err) {
    await server.cleanup();
    throw err;
  }
  return server;
}

/**
 * 使用 Node 内置全局 WebSocket 建立连接并收集事件。
 * 支持 undici 扩展选项 headers（用于携带会话 Cookie）。
 */
export function connectWs(server, options = {}) {
  const { cookie, timeoutMs = 5000 } = options;
  const wsProtocol = server.tls === 'on' ? 'wss' : 'ws';
  const url = `${wsProtocol}://127.0.0.1:${server.port}/ws`;
  if (server.tls === 'on') {
    // 自签名证书下允许测试客户端连接本机 WS
    process.env.NODE_TLS_REJECT_UNAUTHORIZED = '0';
  }
  const headers = {};
  if (cookie) headers.Cookie = cookie;
  const ws = new WebSocket(url, { headers });

  const events = [];
  const waiters = new Set();

  const notify = () => {
    for (const w of [...waiters]) {
      const found = w.predicate(events.slice(w.fromIndex));
      if (found) {
        waiters.delete(w);
        clearTimeout(w.timer);
        w.resolve(found);
      }
    }
  };

  ws.addEventListener('message', (ev) => {
    const raw = typeof ev.data === 'string' ? ev.data : String(ev.data);
    let parsed;
    try {
      parsed = JSON.parse(raw);
    } catch {
      parsed = { type: '__non_json__', raw };
    }
    events.push({ ...parsed, _raw: raw, _at: Date.now() });
    notify();
  });

  const ready = new Promise((resolve, reject) => {
    const timer = setTimeout(() => {
      try {
        ws.close();
      } catch {
        // ignore
      }
      reject(new Error(`WebSocket 连接超时: ${url}`));
    }, timeoutMs);
    ws.addEventListener(
      'open',
      () => {
        clearTimeout(timer);
        resolve();
      },
      { once: true },
    );
    ws.addEventListener(
      'error',
      (e) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket 连接错误: ${e.message || '握手失败'}`));
      },
      { once: true },
    );
    ws.addEventListener(
      'close',
      (ev) => {
        clearTimeout(timer);
        reject(new Error(`WebSocket 握手未完成即关闭（code=${ev.code}, reason=${ev.reason || ''}）`));
      },
      { once: true },
    );
  });

  const client = {
    ws,
    events,
    ready,
    /** 等待匹配 type 字符串或自定义函数的帧；fromIndex 可限定只看某次操作之后的新事件。 */
    waitFor(typeOrPredicate, waitTimeoutMs = 5000, fromIndex = 0) {
      const predicate =
        typeof typeOrPredicate === 'function'
          ? typeOrPredicate
          : (list) => list.find((e) => e.type === typeOrPredicate);
      const immediate = predicate(events.slice(fromIndex));
      if (immediate) return Promise.resolve(immediate);
      return new Promise((resolve, reject) => {
        const waiter = {
          predicate,
          fromIndex,
          resolve,
          timer: setTimeout(() => {
            waiters.delete(waiter);
            reject(
              new Error(
                `等待 WebSocket 事件超时（${waitTimeoutMs}ms）。已收到事件: ${JSON.stringify(
                  events.map((e) => e.type),
                )}`,
              ),
            );
          }, waitTimeoutMs),
        };
        waiters.add(waiter);
      });
    },
    mark() {
      return events.length;
    },
    close() {
      return new Promise((resolve) => {
        if (ws.readyState === WebSocket.CLOSED) return resolve();
        const t = setTimeout(resolve, 1500);
        ws.addEventListener(
          'close',
          () => {
            clearTimeout(t);
            resolve();
          },
          { once: true },
        );
        try {
          ws.close(1000);
        } catch {
          clearTimeout(t);
          resolve();
        }
      });
    },
  };
  return client;
}

/** 在多个 WS 客户端中等待任一收到目标事件。 */
export function waitForAnyWs(clients, type, timeoutMs = 5000) {
  return new Promise((resolve, reject) => {
    const deadline = Date.now() + timeoutMs;
    const timer = setInterval(() => {
      for (const c of clients) {
        const found = c.events.find((e) => e.type === type);
        if (found) {
          clearInterval(timer);
          resolve(found);
          return;
        }
      }
      if (Date.now() >= deadline) {
        clearInterval(timer);
        reject(new Error(`在任一在线 WS 客户端中均未等到事件 ${type}（${timeoutMs}ms）`));
      }
    }, 50);
  });
}

/**
 * 裸 HTTP Upgrade 探测 /ws 握手是否被拒绝（用于无 Cookie 鉴权测试）。
 */
export function probeWsUpgrade(server, headers = {}) {
  return new Promise((resolve) => {
    const key = crypto.randomBytes(16).toString('base64');
    const mod = server.tls === 'on' ? https : http;
    const req = mod.request({
      host: '127.0.0.1',
      port: server.port,
      path: '/ws',
      method: 'GET',
      headers: {
        Connection: 'Upgrade',
        Upgrade: 'websocket',
        'Sec-WebSocket-Version': '13',
        'Sec-WebSocket-Key': key,
        ...headers,
      },
      rejectUnauthorized: false,
      timeout: 5000,
    });
    let settled = false;
    const finish = (val) => {
      if (settled) return;
      settled = true;
      resolve(val);
    };
    req.on('upgrade', (_res, socket) => {
      socket.destroy();
      finish({ upgraded: true, statusCode: 101 });
    });
    req.on('response', (res) => {
      res.resume();
      finish({ upgraded: false, statusCode: res.statusCode });
    });
    req.on('error', (err) => finish({ upgraded: false, statusCode: null, error: err.message }));
    req.on('timeout', () => {
      req.destroy();
      finish({ upgraded: false, statusCode: null, error: 'timeout' });
    });
    req.end();
  });
}

/** 通用启动辅助：初始化管理员并返回带 Cookie 的会话客户端。 */
export async function bootstrapAdmin(server, overrides = {}) {
  const token = await server.readSetupToken();
  const admin = server.client();
  const username = overrides.username || 'admin_user';
  const password = overrides.password || 'AdminPass#2026xYz';
  const res = await admin.request({
    method: 'POST',
    path: '/api/setup/admin',
    body: { token, username, password },
  });
  expectStatus(res, 201, '初始化管理员');
  return { admin, adminUser: res.json.user, token, username, password };
}

/** 由管理员创建邀请并注册用户，返回新用户的会话客户端与用户对象。 */
export async function createInvitedUser(server, adminClient, username, password = 'UserPass#2026xYz') {
  const inv = await adminClient.request({
    method: 'POST',
    path: '/api/invites',
    body: { expiresInSeconds: 3600 },
  });
  expectStatus(inv, 201, '创建邀请');
  const code = inv.json.invite.code;
  const client = server.client();
  const reg = await client.request({
    method: 'POST',
    path: '/api/auth/register',
    body: { inviteCode: code, username, password },
  });
  expectStatus(reg, 201, `邀请注册用户 ${username}`);
  return { client, user: reg.json.user, password, invite: inv.json.invite };
}

/** 注册设备并返回设备对象。 */
export async function registerDevice(client, name, otpkCount = 2) {
  const oneTimeKeys = Array.from({ length: otpkCount }, (_, i) => ({
    keyId: `${name}-otpk-${i}-${crypto.randomBytes(4).toString('hex')}`,
    key: randomB64(32),
  }));
  const body = {
    name,
    identityKey: randomB64(32),
    oneTimeKeys,
  };
  const res = await client.request({
    method: 'POST',
    path: '/api/devices',
    body,
  });
  expectStatus(res, 201, `注册设备 ${name}`);
  return { device: res.json.device, oneTimeKeys, identityKey: body.identityKey };
}
