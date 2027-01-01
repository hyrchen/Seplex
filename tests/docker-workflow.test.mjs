import assert from 'node:assert/strict';
import { existsSync, readFileSync } from 'node:fs';
import test from 'node:test';

test('仅推送 v* 标签时发布双架构镜像及四种标签', () => {
  const path = '.github/workflows/docker.yml';
  assert.ok(existsSync(path), '缺少 Docker 发布工作流');
  const workflow = readFileSync(path, 'utf8');
  assert.match(workflow, /on:\s+push:\s+tags:\s+- "v\*"\s+permissions:/);
  assert.match(workflow, /platforms: linux\/amd64,linux\/arm64/);
  assert.match(workflow, /push: true/);
  for (const pattern of ['{{version}}', '{{major}}.{{minor}}', '{{major}}']) {
    assert.ok(workflow.includes(`type=semver,pattern=${pattern}\n`));
  }
  assert.match(workflow, /type=raw,value=latest/);
});

test('根目录镜像以非 root 用户运行，并保留数据卷和健康检查', () => {
  assert.ok(existsSync('Dockerfile'), '缺少根目录 Dockerfile');
  const runtime = readFileSync('Dockerfile', 'utf8').split(/^FROM /m).at(-1);
  assert.match(runtime, /^USER node$/m);
  assert.match(runtime, /^VOLUME \["\/data"\]$/m);
  assert.match(runtime, /^HEALTHCHECK .*\n.*\/healthz/m);
});
