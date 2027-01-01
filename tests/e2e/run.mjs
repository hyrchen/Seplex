import assert from 'node:assert/strict';
import { execFileSync } from 'node:child_process';
import { mkdtempSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { pathToFileURL } from 'node:url';
import { setTimeout as delay } from 'node:timers/promises';
import { startServer } from '../blackbox/harness.mjs';

const { chromium } = await import(
  process.env.PW_MODULE ? pathToFileURL(process.env.PW_MODULE).href : 'playwright'
);
const dir = mkdtempSync(join(tmpdir(), 'sepril-ui-'));
console.log(dir);
const started = Date.now(),
  pages = [],
  errors = [],
  checks = [],
  expected = [];
const expired = [];
let browser, server, groupPath;
const button = (p, name) => p.getByRole('button', { name, exact: true });
const dialog = (p) => p.getByRole('dialog');
const room = (p, hasText) => p.locator('[data-room]').filter({ hasText });
const message = (p, hasText) => p.locator('article').filter({ hasText });
const visible = (l) => l.waitFor({ state: 'visible' });
const gone = (l) => l.waitFor({ state: 'detached' });
const input = (p) => p.getByLabel('消息内容');
const burn = (p) => message(p, '阅后即焚消息');
async function layout(p, stage) {
  const sizes = await p.evaluate(() => [
    innerWidth,
    document.documentElement.scrollWidth,
    document.body.scrollWidth,
  ]);
  console.log(stage, sizes);
  if (Math.max(...sizes) > sizes[0]) errors.push([stage, sizes]);
}
async function check(name, run, required = false) {
  const t = Date.now();
  try {
    await run();
    checks.push([name, 'PASS', Date.now() - t]);
  } catch (e) {
    process.exitCode = 1;
    checks.push([name, 'FAIL', Date.now() - t, e.message]);
    console.error(e.stack);
    await Promise.allSettled(
      pages.map(async (p, i) => {
        console.log(i, (await p.locator('body').innerText()).slice(-450));
        if (!(await p.locator('#password').count()))
          await p.screenshot({ path: join(dir, `${name}-${i}.png`) });
        await p.keyboard.press('Escape');
      }),
    );
    if (required) throw e;
  } finally {
    console.log(checks.at(-1));
  }
}
async function account(user, code, width, setup = false) {
  const ctx = await browser.newContext({
    baseURL: server.baseUrl,
    viewport: { width, height: 812 },
  });
  ctx.setDefaultTimeout(8500);
  const p = await ctx.newPage();
  pages.push(p);
  const network = (url) => {
    const u = new URL(url);
    if (/^(https?|wss?):$/.test(u.protocol) && u.hostname !== '127.0.0.1')
      errors.push([user, 'external', u.origin]);
  };
  ctx.on('request', (r) => network(r.url()));
  p.on('websocket', (ws) => {
    network(ws.url());
    ws.on('framereceived', ({ payload }) => {
      if (typeof payload === 'string' && payload.includes('group.message.expired'))
        expired.push(payload);
    });
  });
  p.on('pageerror', (e) => errors.push([user, e.message]));
  p.on('console', (m) => {
    if (m.type() !== 'error' && !/Content Security Policy|wasm.*fail/i.test(m.text())) return;
    const url = m.location().url?.split('?')[0];
    const entry = [user, url, m.text()];
    if (url?.endsWith('/api/auth/me') && m.text().includes('401')) expected.push(entry);
    else errors.push(entry);
  });
  await p.goto(setup ? '/' : '/#/register');
  if (setup) await p.getByLabel('系统标题').fill('Sepril QA');
  await p.locator('#code').fill(code);
  await layout(p, user + ' form');
  await p.locator('#username').fill(user);
  await p.locator('#password').fill('Sepril-demo-2026!');
  await button(p, setup ? '创建管理员' : '注册并登录').click();
  await visible(p.locator('aside header'));
  await layout(p, user + ' list');
  return p;
}
async function open(p, name) {
  await room(p, name).click();
  await visible(input(p));
  await layout(p, name);
}
async function reload(p, name) {
  await p.reload();
  await open(p, name);
}
async function send(p, text, ...others) {
  await input(p).fill(text);
  await button(p, '发送').click();
  await Promise.all([p, ...others].map((q) => visible(message(q, text))));
}
async function menu(p, name) {
  await button(p, '群聊操作').click();
  await p.getByRole('menuitem', { name }).click();
}
async function submit(p, name) {
  await button(dialog(p), name).click();
  await gone(dialog(p));
}
async function option(p, value) {
  await button(p, '发送选项').click();
  const label = value === 'custom' ? '下一条保留' : '阅后即焚';
  await dialog(p).getByRole('combobox', { name: label, exact: true }).selectOption(value);
  if (value === 'custom') {
    await p.getByLabel('下一条保留时长').fill('4');
    await p.getByLabel('下一条保留单位').selectOption('1');
  }
  await submit(p, '保存');
}
try {
  server = await startServer({
    env: { SEPRIL_EXPIRY_SWEEP_MS: '200', SEPRIL_BURN_GRACE_SECONDS: '1' },
  });
  browser = await chromium.launch({
    headless: true,
    executablePath: process.env.CHROME_PATH,
    channel: 'chromium',
  });
  console.log(browser.version());
  let a, b, c;
  await check(
    'accounts',
    async () => {
      const admin = await account(
        'owner',
        server.logs.stdout.match(/Setup token:\s*(\S+)/)[1],
        1280,
        true,
      );
      const users = [];
      for (const name of ['alice', 'bobby', 'carol']) {
        const res = await admin.request.post('/api/invites', {
          headers: { 'x-sepril-client': 'web' },
          data: { expiresInSeconds: 3600 },
        });
        assert.equal(res.status(), 201);
        users.push(
          await account(name, (await res.json()).invite.code, name === 'bobby' ? 375 : 1280),
        );
      }
      [a, b, c] = users;
    },
    true,
  );
  await check(
    'create',
    async () => {
      await button(a.locator('aside header'), '创建群聊').click();
      await a.getByLabel('群名', { exact: true }).fill('SeprilQA');
      for (const name of ['bobby', 'carol']) await a.getByRole('checkbox', { name }).check();
      const created = a.waitForResponse(
        (r) => r.url().endsWith('/api/groups') && r.request().method() === 'POST',
      );
      await submit(a, '创建群聊');
      groupPath = '/api/groups/' + (await (await created).json()).group.id;
      await visible(input(a));
      await layout(a, 'group');
      await Promise.all([b, c].map((p) => open(p, 'SeprilQA')));
    },
    true,
  );
  await check('live', async () => {
    await send(a, 'group-alpha', b, c);
    await send(b, 'group-beta', a, c);
  });
  await check('history', async () => {
    await Promise.all(
      [a, b, c].map(async (p) => {
        await reload(p, 'SeprilQA');
        for (const m of ['group-alpha', 'group-beta']) await visible(message(p, m));
      }),
    );
  });
  await check('image', async () => {
    const buffer = await a.screenshot({ clip: { x: 0, y: 0, width: 96, height: 96 } });
    await a
      .locator('input[type=file]')
      .setInputFiles({ name: 'sample.png', mimeType: 'image/png', buffer });
    await visible(button(a, '放大图片'));
    await button(b, '放大图片').click();
    await dialog(b)
      .locator('img')
      .evaluate((img) => img.decode());
    await layout(b, 'lightbox');
    await b.keyboard.press('Escape');
    await gone(dialog(b));
  });
  await check('video', async () => {
    const path = join(server.dataDir, 'sample.mp4');
    execFileSync(
      'ffmpeg',
      [
        '-loglevel',
        'error',
        '-f',
        'lavfi',
        '-i',
        'color=c=blue:s=128x96:d=1',
        '-c:v',
        'libx264',
        path,
      ],
      { timeout: 10000 },
    );
    await a.locator('input[type=file]').setInputFiles(path);
    await visible(b.locator('article video[src]'));
  });
  await check('recall', async () => {
    await send(a, 'recall-qa', b, c);
    await button(message(a, 'recall-qa'), '撤回消息').click();
    await submit(a, '撤回');
    await Promise.all(
      [a, b, c].map(async (p) => {
        await gone(message(p, 'recall-qa'));
        await visible(p.locator('article[data-status=recalled]').last());
      }),
    );
  });
  // 四个上下文共用一个回环 IP；将密集 UI 操作分到三个默认限流窗口。
  if (!process.argv.includes('--burst')) await delay(61000);
  await check('retention', async () => {
    await option(a, 'custom');
    await send(a, 'short-qa', b, c);
    await Promise.all(
      [a, b, c].map(async (p) => {
        await gone(message(p, 'short-qa'));
        await visible(message(p, '消息已过期'));
      }),
    );
  });
  for (const mode of ['view_once', '3'])
    await check('burn-' + mode, async () => {
      await option(a, mode);
      const secret = 'hidden-' + mode;
      await input(a).fill(secret);
      const posted = a.waitForResponse(
        (r) => r.url().endsWith(groupPath + '/messages') && r.request().method() === 'POST',
      );
      await button(a, '发送').click();
      const { message: m } = await (await posted).json();
      await Promise.all([a, b, c].map((p) => visible(burn(p).last())));
      assert.ok(!(await b.locator('body').textContent()).includes(secret));
      await burn(b).getByText('点击查看').click();
      await visible(dialog(b).getByText(secret));
      if (mode === 'view_once') await button(b, '关闭并销毁').click();
      else await visible(dialog(b).getByText(/秒后销毁/));
      await gone(dialog(b));
      await gone(burn(b));
      await visible(message(b, '消息已销毁').last());
      await visible(burn(a).last());
      await burn(c).last().getByText('点击查看').click();
      await visible(dialog(c).getByText(secret));
      if (mode === 'view_once') await button(c, '关闭并销毁').click();
      await gone(dialog(c));
      if (mode === '3') {
        await delay(1600); // 超过服务端 1 秒宽限及两个扫描周期
        const device = (await posted).request().headers()['x-sepril-device-id'];
        assert.ok(device);
        const res = await a.request.get(groupPath + '/messages', {
          headers: { 'x-sepril-device-id': device },
        });
        assert.equal(res.status(), 200);
        const unread = (await res.json()).messages.find((x) => x.id === m.id);
        assert.equal(unread.status, 'active');
        assert.equal(unread.revealedAt, null);
        await reload(b, 'SeprilQA');
        await visible(message(b, 'group-alpha'));
        assert.equal(await burn(b).count(), 0);
      }
    });
  if (!process.argv.includes('--burst')) await delay(61000);
  await check('rename', async () => {
    await menu(a, '修改群名');
    await a.getByLabel('群名', { exact: true }).fill('NewQA');
    await submit(a, '保存');
    await visible(room(c, 'NewQA'));
  });
  await check('remove', async () => {
    await menu(a, '查看成员');
    await button(dialog(a).locator('li').filter({ hasText: 'carol' }), '移除').click();
    await submit(a, '移除');
    assert.equal((await c.request.get(groupPath)).status(), 404);
    await gone(input(c));
    await send(a, 'after-remove', b);
  });
  await check('add', async () => {
    await menu(a, '添加成员');
    await a.getByRole('checkbox', { name: 'carol' }).check();
    await submit(a, '添加成员');
    await open(c, 'NewQA');
    await send(a, 'after-add', b, c);
  });
  await check('leave', async () => {
    await menu(b, '退出群聊');
    await submit(b, '退出群聊');
    await gone(input(b));
    assert.equal((await b.request.get(groupPath)).status(), 404);
    await send(a, 'after-leave', c);
  });
  await check('direct', async () => {
    await a.locator('[aria-label="发起私聊"]').click();
    await button(dialog(a), 'bobby').click();
    await gone(dialog(a));
    await send(a, 'direct-alpha');
    await open(b, 'alice');
    await visible(message(b, 'direct-alpha'));
    await send(b, 'direct-beta', a);
    for (const [p, name] of [
      [a, 'bobby'],
      [b, 'alice'],
    ]) {
      await reload(p, name);
      for (const text of ['direct-alpha', 'direct-beta']) await visible(message(p, text));
    }
  });
} finally {
  try {
    await browser?.close();
  } finally {
    await server?.cleanup();
  }
  const report = { checks, errors, expected, ms: Date.now() - started };
  writeFileSync(join(dir, 'result.json'), JSON.stringify(report, null, 2));
  console.log({ errors, guest401: expected.length, ms: report.ms });
  if (errors.length) process.exitCode = 1;
}
