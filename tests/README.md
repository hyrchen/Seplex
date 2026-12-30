# Sepril 黑盒测试与 Docker 冒烟说明

本目录及 `scripts/docker-smoke.*` 为独立测试资产，不修改任何服务端产品代码。所有本地网络请求与监听仅使用 `127.0.0.1`。测试依赖均为 Node.js 22+ 内置模块（`node:test` 无需启用，测试由 `run.mjs` 统一调度；WebSocket 使用 Node 内置全局 `WebSocket`）。

## 一、前置条件

1. **Node.js ≥ 22**（开发环境实测 Node 26 亦可）。
2. **先完成构建**：服务端构建产物默认位于 `apps/server/dist/index.js`。
   若仓库配置了 `$env:npm_config_cache` 要求（Windows 沙箱），先执行：
   ```powershell
   $env:npm_config_cache = Join-Path $env:TEMP 'npm-cache-sepril'
   npm run build
   ```
   本黑盒测试本身**不需要 npm install 或新增第三方依赖**。
3. **Docker 冒烟前置条件**：本机 Docker 守护进程可用（`docker version` 成功），且存在 `curl`（Windows 10+ 自带 `curl.exe`）。
   - 镜像默认 `ghcr.io/hyrchen/sepril:latest`；若尚未发布远程镜像，可用 `-Build` / `--build` 从本地 `docker/Dockerfile` 构建临时镜像。

## 二、运行黑盒测试

```powershell
# 默认：启动 apps/server/dist/index.js（SEPRIL_TLS=off），依次运行 9 个场景
node tests/blackbox/run.mjs

# 仅运行群聊契约场景（编号 9）
node tests/blackbox/run.mjs --only 9

# 自定义入口或 TLS 模式
node tests/blackbox/run.mjs --server apps/server/dist/index.js --tls on

# 只运行部分场景（按场景编号）
node tests/blackbox/run.mjs --only 1,3,5

# 查看帮助
node tests/blackbox/run.mjs --help
```

### 执行机制与隔离

- 每个场景都会启动一个**全新的被测子进程**（独立随机空闲端口、独立临时 `SEPRIL_DATA_DIR`、`SEPRIL_HOST=127.0.0.1`），场景结束后自动停止子进程并清理临时目录（Windows 下若 `SIGTERM` 超时未退出会回退 `taskkill /PID ... /T /F`）。
- 场景 5（阅后即焚）自动注入 `SEPRIL_BURN_GRACE_SECONDS=1`、`SEPRIL_EXPIRY_SWEEP_MS=200`；场景 6（保留与附件）注入 `SEPRIL_MAX_UPLOAD_MB=1`、`SEPRIL_EXPIRY_SWEEP_MS=200`；场景 7（WS）注入 `SEPRIL_BURN_GRACE_SECONDS=1`、`SEPRIL_EXPIRY_SWEEP_MS=200`；场景 9（群聊）通过 `scenario.env` 注入 `SEPRIL_MAX_GROUP_MEMBERS=3`（测试小上限以验证 `GROUP_LIMIT_EXCEEDED`）、`SEPRIL_BURN_GRACE_SECONDS=1`、`SEPRIL_EXPIRY_SWEEP_MS=200`。
- 若被测服务端只覆盖 1:1 场景而尚未实现群聊，可仅运行 `--only 1,2,3,4,5,6,7,8`（默认全量会包含场景 9，在群聊未实现时按失败/未就绪报告）。
- 子进程的 stdout/stderr 会被捕获，用于断言 `Setup token:` 输出、重启不再打印 token，以及日志不含密码/密文/Cookie。
- 环境变量 `SEPRIL_TEST_TLS=on` 开启 TLS 测试时，请求助手使用 `rejectUnauthorized: false` 连接自签名证书，并检查 `Strict-Transport-Security` 头。

### 场景清单

| 编号 | 场景文件 | 覆盖点 |
|---|---|---|
| 1 | `01-setup.mjs` | `/healthz`、stdout 与 `setup-token.txt`、错误 token 403、初始化 201 与 Cookie、token 文件删除、二次 setup 409、重启不再输出 token |
| 2 | `02-auth.mjs` | 登录/me/logout、错误密码 401、Cookie 属性、缺少 `x-sepril-client` 403 `CSRF_REJECTED`、邀请创建/列表 `revokedAt`、邀请注册、二次使用 400、吊销后 400、非管理员 403、登录限流 429 |
| 3 | `03-devices.mjs` | 注册/列表设备、claim 与补充 OTPK 缺/错 `x-sepril-device-id` 403 `DEVICE_MISMATCH`、OTPK 单次领取与耗尽返回 `null`、补足 OTPK、非本人设备拒绝、删除设备及删除后上下文失效 |
| 4 | `04-messages.mjs` | 多设备信封定向隔离、发送方及同账号其他设备 `envelope=null`、越权拉取/撤回限制、`recipientId` 字段、会话列表、撤回后 `status='recalled'` 且 `envelope=null` |
| 5 | `05-burn.mjs` | `view_once` 历史 `envelope=null`、reveal 返回密文并写 `revealedAt`、重复 reveal 不改 `revealedAt`、destroy 幂等及 reveal 409 `MESSAGE_GONE`；`seconds` 模式 `destroyAt = revealedAt + seconds`、宽限到期强删后列表消失且 reveal 失败 |
| 6 | `06-retention-attachments.mjs` | 二进制附件上传、0 字节 400、>1MB 413 `PAYLOAD_TOO_LARGE`、上传者与消息参与者下载一致、非参与者 404 `NOT_FOUND`、未登录 401、`Cache-Control: no-store`、重复绑定附件 400、撤回/销毁/retention 到期后附件不可下载与消息硬删除 |
| 7 | `07-websocket.mjs` | 无 Cookie 握手拒绝（401）、在线收件人 `message.new`（无密文）、`message.recalled`、`message.destroyed`、`message.expired`、`device.key_changed`；同时记录 `presence` 与 `typing` 观察结果 |
| 8 | `08-headers-logs.mjs` | 严格 CSP 各指令、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`、TLS 下 HSTS；捕获 stdout/stderr 断言不含密码、密文、Cookie、token |
| 9 | `09-groups.mjs` | 群创建/查询/成员列表（设备信息）/仅 owner 改群名；owner 加人、超限 `400 GROUP_LIMIT_EXCEEDED`、移除成员后群/消息/会话密钥/附件均 404、主动退群、owner 退群自动转移给最早加入成员、最后一人退群 204 删群；群会话密钥信封定向分发（`group.session_key` 不含密文、按目标设备隔离、非本人设备 403/404）；群消息密文字段一致、非成员 404、`group.message.new` 不含密文、retention 到期不返回；群阅后即焚共享 `revealedAt`/`destroyAt`、seconds 宽限到期强删并广播 `group.message.expired`、view_once destroy 后他人 reveal 409 `MESSAGE_GONE`、destroy/撤回/过期级联删除附件 blob；非发送者撤回拒绝、`group.message.recalled`；`group.updated`/`group.deleted` 广播 |

### 退出码

| 退出码 | 含义 |
|---|---|
| `0` | 所有执行的场景全部通过 |
| `1` | 存在场景断言失败（黑盒缺陷） |
| `2` | 服务端未就绪（构建产物缺失、`dist/index.js` 启动即崩溃、`/healthz` 不可达），或参数错误 |

若服务端尚未实现/构建，`run.mjs` 会明确打印 `[未就绪]` 与构建提示并返回非零退出码，不会静默崩溃或无限等待。

### 群聊场景（09）的未就绪/失败诊断

- 场景 9 启动被测子进程时使用独立环境变量：`SEPRIL_MAX_GROUP_MEMBERS=3`、`SEPRIL_BURN_GRACE_SECONDS=1`、`SEPRIL_EXPIRY_SWEEP_MS=200`（其余配置沿用 harness 默认 `SEPRIL_HOST=127.0.0.1`、`SEPRIL_TLS=off`）。
- 若服务端已实现阶段 1（1:1 核心）但**尚未实现群聊**（阶段 1b）：首个 `POST /api/groups` 返回 404 时，场景抛出 `ServerNotReadyError`（提示 `群聊服务端契约未就绪` 并打印服务端日志尾部）。由于进程本身仍存活，`run.mjs` 的 `isNotReady` 判定（`ServerNotReadyError` 或子进程退出）会命中，场景汇总标记 `NOT_READY`；单独运行 `--only 9` 时全部失败且均为未就绪，退出码为 `2`（若与 1–8 混跑且部分通过则退出码为 `1`），不会输出无意义堆栈或卡死。
- 若构建产物本身缺失，`run.mjs` 预检打印 `[未就绪] 找不到服务端构建产物` 并以退出码 `2` 结束。
- 若群路由已挂载但部分接口返回 404（例如后续成员管理/会话密钥/消息子接口缺失），则按普通黑盒断言失败报告（`FAIL`），方便在阶段 4 直接汇总为缺陷清单。

### 未做耗时测试的契约项

- `view_once` 兜底清理条件（`revealedAt + 1800s <= now` 时硬删除并广播 `message.expired`）：因为需真实等待 30 分钟，未在黑盒脚本内计时验证，建议由服务端单元测试（可注入时钟）覆盖。

## 三、Docker 冒烟脚本

### PowerShell（Windows / 跨平台 pwsh）

```powershell
# 拉取并使用指定镜像（默认 ghcr.io/hyrchen/sepril:latest），映射 127.0.0.1:8443 -> 8443
pwsh -File scripts/docker-smoke.ps1

# 指定镜像或环境变量 $env:IMAGE
pwsh -File scripts/docker-smoke.ps1 -Image ghcr.io/hyrchen/sepril:sha-abc1234
$env:IMAGE = 'my-local-tag:latest'; pwsh -File scripts/docker-smoke.ps1

# 本地构建临时镜像并指定宿主端口（避免本机 8443 被占用）
pwsh -File scripts/docker-smoke.ps1 -Build -HostPort 18443
```

参数：
- `-Image <name>`：被测镜像（默认读取环境变量 `IMAGE`，未设置则为 `ghcr.io/hyrchen/sepril:latest`）。
- `-HostPort <port>`：宿主机映射端口（默认 `8443`，始终绑定 `127.0.0.1`）。
- `-Build`：本地 `docker build` 构建临时镜像并在结束时清理。
- `-BuildContext` / `-Dockerfile`：构建上下文（默认仓库根）与 Dockerfile 相对路径（默认 `docker/Dockerfile`）。

### Bash（Linux / macOS / Git Bash）

```bash
bash scripts/docker-smoke.sh
IMAGE=my-local-tag:latest bash scripts/docker-smoke.sh
bash scripts/docker-smoke.sh --image ghcr.io/hyrchen/sepril:latest --host-port 18443
bash scripts/docker-smoke.sh --build --host-port 18443
```

参数与 PowerShell 对应：`--image` / 环境变量 `IMAGE`、`--host-port`、`--build`、`--context`、`--dockerfile`。

### 验证流程与清理

两个脚本执行相同步骤，退出码 `0` 为通过、`1` 为失败（`bash` 参数错误为 `2`）：
1. 检查 Docker 可用，拉取或构建指定镜像。
2. 创建临时命名卷（`sepril-smoke-data-<pid>`）并以 `-p 127.0.0.1:<HostPort>:8443` 启动独立命名容器（`sepril-smoke-<pid>`），不触碰正式 `sepril` 容器或卷。
3. 校验容器运行/`healthy` 且 `curl -k https://127.0.0.1:<port>/healthz` 返回 HTTP 200。
4. 校验容器日志包含 `Setup token:`，通过 HTTPS `POST /api/setup/admin` 完成初始化，并确认容器内 `/data/setup-token.txt` 已删除。
5. `docker restart` 后重新等待健康：确认日志中 `Setup token:` 次数未增加，使用管理员账号重新登录 `/api/auth/login` 200 且 `/api/auth/me` 返回该用户（证明 `/data` 持久化生效）。
6. 无论成功或失败，`finally` / `trap EXIT` 都会强制删除本次创建的临时容器、临时卷、临时本地构建镜像与临时 Cookie 文件；失败时会额外输出已打码的容器尾部日志辅助定位。
