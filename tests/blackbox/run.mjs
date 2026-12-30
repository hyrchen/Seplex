#!/usr/bin/env node
/**
 * Sepril 服务端黑盒测试入口。
 *
 * 用法：
 *   node tests/blackbox/run.mjs [--server apps/server/dist/index.js] [--tls off|on] [--only 1,2,5]
 *
 * 前置条件：服务端已完成构建（如 npm run build），默认入口 apps/server/dist/index.js。
 * 所有网络请求仅访问 127.0.0.1。
 */
import fs from 'node:fs';
import path from 'node:path';
import {
  DEFAULT_SERVER_ENTRY,
  ServerNotReadyError,
  startServer,
} from './harness.mjs';

import s01 from './01-setup.mjs';
import s02 from './02-auth.mjs';
import s03 from './03-devices.mjs';
import s04 from './04-messages.mjs';
import s05 from './05-burn.mjs';
import s06 from './06-retention-attachments.mjs';
import s07 from './07-websocket.mjs';
import s08 from './08-headers-logs.mjs';
import s09 from './09-groups.mjs';

const ALL_SCENARIOS = [s01, s02, s03, s04, s05, s06, s07, s08, s09];

function parseArgs(argv) {
  const opts = {
    server: process.env.SEPRIL_SERVER_ENTRY || DEFAULT_SERVER_ENTRY,
    tls: process.env.SEPRIL_TEST_TLS || 'off',
    only: null,
    timeoutMs: Number(process.env.SEPRIL_TEST_TIMEOUT_MS || 120000),
  };
  for (let i = 0; i < argv.length; i++) {
    const arg = argv[i];
    if (arg === '--server' && argv[i + 1]) opts.server = path.resolve(argv[++i]);
    else if (arg === '--tls' && argv[i + 1]) opts.tls = argv[++i];
    else if (arg === '--only' && argv[i + 1]) opts.only = argv[++i].split(',').map((s) => s.trim());
    else if (arg === '--help' || arg === '-h') {
      console.log(
        [
          'Sepril 黑盒测试',
          '  node tests/blackbox/run.mjs [--server <入口路径>] [--tls off|on] [--only 1,2,3]',
          '',
          '参数与环境变量：',
          '  --server <path>   服务端入口（默认 apps/server/dist/index.js，或 SEPRIL_SERVER_ENTRY）',
          '  --tls off|on      服务端 SEPRIL_TLS 模式（默认 off，或 SEPRIL_TEST_TLS）',
          '  --only 1,3,9      仅运行指定编号场景（1–9）',
          '',
          '退出码：0 全部通过；1 存在断言失败；2 服务端未就绪/未构建导致无法启动测试。',
        ].join('\n'),
      );
      process.exit(0);
    } else {
      console.error(`未知参数: ${arg}（使用 --help 查看帮助）`);
      process.exit(2);
    }
  }
  if (!['off', 'on'].includes(opts.tls)) {
    console.error(`--tls 仅支持 off 或 on，收到: ${opts.tls}`);
    process.exit(2);
  }
  return opts;
}

async function main() {
  const opts = parseArgs(process.argv.slice(2));
  const selected = ALL_SCENARIOS.filter((s) => {
    if (!opts.only) return true;
    const num = String(s.name.match(/^\d+/)?.[0]);
    return opts.only.includes(num);
  });

  console.log('=== Sepril 黑盒测试 ===');
  console.log(`服务端入口: ${path.resolve(opts.server)}`);
  console.log(`TLS 模式:   SEPRIL_TLS=${opts.tls}（监听地址固定 127.0.0.1）`);
  console.log(`执行场景数: ${selected.length}\n`);

  // 预检：服务端入口是否存在（避免并行开发期间未构建造成无意义堆栈）
  const entry = path.resolve(opts.server);
  if (!fs.existsSync(entry)) {
    console.error('[未就绪] 找不到服务端构建产物:', entry);
    console.error('诊断：服务端尚未构建或构建产物路径不正确。');
    console.error('请先完成服务端实现并执行 `npm run build`，或使用 `--server <入口路径>` 指定。');
    process.exit(2);
  }

  const results = [];
  let notReadyCount = 0;

  for (const scenario of selected) {
    const startedAt = Date.now();
    console.log(`\n────────────────────────────────────────`);
    console.log(`开始：${scenario.name}`);
    const logs = [];
    const log = (msg) => {
      logs.push(msg);
      console.log(`  [✓] ${msg}`);
    };

    let server = null;
    let failure = null;
    try {
      server = await startServer({ entry, tls: opts.tls, env: scenario.env || {} });
      await scenario.run({ server, log, logBuffer: logs });
    } catch (err) {
      failure = err;
      if (server) {
        console.error('  [服务端日志尾部]\n' + server.logs.combined.slice(-2000));
      }
    } finally {
      if (server) await server.cleanup();
    }

    const elapsedMs = Date.now() - startedAt;
    if (!failure) {
      console.log(`通过：${scenario.name}（${elapsedMs}ms）`);
      results.push({ name: scenario.name, ok: true, elapsedMs, error: null });
    } else {
      const isNotReady = failure instanceof ServerNotReadyError || server?.child?.exitCode !== null;
      if (isNotReady) {
        notReadyCount++;
        console.error(`未就绪/服务异常退出：${scenario.name}（${elapsedMs}ms）`);
      } else {
        console.error(`失败：${scenario.name}（${elapsedMs}ms）`);
      }
      console.error(`  原因: ${failure.message}`);
      if (failure.logs?.combined) {
        console.error(`  服务端日志:\n${failure.logs.combined.slice(-2000)}`);
      }
      results.push({
        name: scenario.name,
        ok: false,
        notReady: isNotReady,
        elapsedMs,
        error: failure.message,
      });
    }
  }

  console.log('\n=== 黑盒测试汇总 ===');
  for (const r of results) {
    const tag = r.ok ? 'PASS' : r.notReady ? 'NOT_READY' : 'FAIL';
    console.log(`  [${tag}] ${r.name} (${r.elapsedMs}ms)`);
  }
  const failed = results.filter((r) => !r.ok);
  const passed = results.length - failed.length;
  console.log(`\n合计 ${results.length} 个场景：通过 ${passed}，未通过 ${failed.length}（其中服务未就绪/异常退出 ${notReadyCount}）。`);

  if (failed.length === 0) {
    console.log('全部场景通过 ✔');
    process.exit(0);
  }
  // 全部失败且全部属于服务未就绪 → 返回退出码 2
  process.exit(failed.length === results.length && notReadyCount === failed.length ? 2 : 1);
}

main().catch((err) => {
  console.error('测试运行器发生未预期错误:', err);
  process.exit(2);
});
