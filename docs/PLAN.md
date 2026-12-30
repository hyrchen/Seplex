# Sepril 实施计划（主 agent 维护）

> 来源：会话 20《Docker 一键部署私域加密聊天工具》产品方向与需求，由主 agent 拆分为可验收阶段。
>
> 说明：会话 20 的第二段规划在“单条消息保留期限”处因连接中断被截断，本文件在保留其全部已确认内容的基础上补齐实施细节；产品名以仓库名 **Sepril** 为准（会话 20 中的 `CipherChat` 为暂定名）。

## 1. 产品定位与范围

**纯 Web 端、私有化部署、端到端加密（E2EE）、服务端零明文、以消息隐私为核心的私域即时聊天工具。**

核心承诺：服务器被入侵、数据库被拖走、流量被完整截获，攻击者仍无法仅凭服务端数据读取聊天内容；服务器管理员默认无法读取消息明文。

### 1.1 v1 必须交付（P0）

| 能力 | 要求 |
|---|---|
| 部署 | 单条 `docker run` 一键部署，单容器，数据集中 `/data`，支持 amd64/arm64 |
| 访问方式 | 仅 Web，响应式适配电脑/手机/平板，可添加到主屏幕（PWA 清单） |
| 用户体系 | 私域邀请制，禁止公开注册；首次启动生成一次性管理员初始化凭证（输出到容器日志） |
| 通信 | 实时 WebSocket；文字、图片、视频消息 |
| 群聊（首要场景） | 小规模私域群聊（默认上限 50 人，`SEPRIL_MAX_GROUP_MEMBERS` 可调）；创建群、加人/移除/退群、群主自动转移、群名修改；Megolm 群端到端加密（群会话密钥经 Olm 1:1 分发给成员各设备，成员变更轮换）；群聊同样支持阅后即焚、定时删除、撤回、加密附件 |
| 私聊 | 保留 1:1 私聊（Olm 会话），作为群聊之外的补充 |
| 加密 | 传输 TLS 1.3；私聊端到端加密（Olm：X3DH + Double Ratchet）；群聊端到端加密（Megolm 群 ratchet + Olm 分发会话密钥）；附件客户端分块认证加密；密码 Argon2id |
| 设备管理 | 每浏览器设备独立密钥；设备列表、吊销；安全码（SAS）核验；密钥变更告警 |
| 阅后即焚 | 关闭 / 查看一次 / 3s / 5s / 10s / 30s / 60s / 自定义；默认隐藏内容需点击查看，带倒计时；支持文字、图片、视频 |
| 定时自动删除 | 全局默认、会话级、单条消息三个作用范围；预设 1 分钟 ~ 30 天、指定日期时间、永久保留、自定义；过期后服务端删除密文与附件，客户端删除本地副本 |
| 消息撤回 | 发送者可撤回，通知双方删除 |
| 隐私默认 | 不在服务端日志记录正文/密文；不加载任何第三方资源（无 CDN、无统计、无遥测、无外链字体）；默认不生成链接预览 |
| 消息通知 | 仅站内提示，默认不显示正文 |

### 1.2 v1 明确不做（P1 以后再评估）

- 大群/公开社区（> 50 人、频道、超级群）；v1 群聊定位小规模私域群组
- 独立客户端 / 移动原生应用（纯 Web 的安全边界已在安全文档中说明）
- 端到端加密的语音/视频通话
- 自动申请 ACME 证书（v1 支持自带证书与反向代理；容器默认自签名 HTTPS）
- 跨设备历史同步（每个设备独立保存本设备历史；登录同一账号的新设备不继承旧设备明文历史）
- 新成员查看加入前的群历史消息（v1 前向保护，不做历史密钥重发）
- 群管理员分级（v1 仅群主可管理成员与群名，其余为普通成员）

## 2. 技术方案基线

主 agent 已确认以下基线，各阶段不得擅自更换；确需调整须回报主 agent。

| 层 | 选型 | 说明 |
|---|---|---|
| Monorepo | npm workspaces：`apps/server`、`apps/web`、`packages/shared` | 统一 `npm run build / typecheck / test` |
| 服务端 | Node.js 22 LTS + TypeScript + Fastify 5 + `ws` + `better-sqlite3` | 单进程单容器；SQLite WAL 模式；`hash-wasm` 实现 Argon2id（避免原生编译问题，便于多架构镜像） |
| 前端 | React 19 + Vite 7 + TypeScript + **Tailwind CSS v4** + **限额 shadcn/ui**（Radix 原语 + 本地拷贝少量基础组件） | 纯 SPA，静态资源由同一服务端进程提供；**移动端与桌面端同等重要（双端适配）**：移动端 safe-area/100dvh/44px 触控目标/底部导航与全屏查看器 + 桌面端侧栏/双栏布局/键盘与右键菜单等各自打磨；不使用外部 CDN/字体/图标远程资源（图标用 `lucide-react` 本地打包），不使用任何遥测 |
| 消息 E2EE | `@matrix-org/olm`（WASM） | 私聊用 Olm（X3DH + Double Ratchet），群聊用 Megolm（OutboundGroupSession/InboundGroupSession），群会话密钥经 Olm 1:1 分发；SAS 安全码核验设备；只在浏览器端调用 |
| 附件加密 | `libsodium-wrappers-sumo`（XChaCha20-Poly1305） | 客户端分块加密；缩略图同样加密 |
| 本地存储 | IndexedDB（`idb`） | 仅存本设备数据；退出登录可清除 |
| 校验 | `zod`（共享协议校验） | 前后端共用 schema |
| 测试 | `vitest`（单元/集成）；Playwright 仅在环境可用时用于浏览器冒烟 | 本地 HTTP/WS 测试服务必须只监听 `127.0.0.1` |
| 镜像 | 多阶段 `node:22-bookworm-slim`；GHCR `ghcr.io/hyrchen/sepril` | 见第 5 节部署规格 |

> 命名统一：产品/包作用域 `sepril`，镜像 `ghcr.io/hyrchen/sepril`，容器名 `sepril`，数据卷 `sepril-data`。

## 3. 安全设计要点（验收依据）

### 3.1 传输与账号

- 进程内 HTTPS：默认自签名证书（首次启动生成并存 `/data/certs/`，SAN 含 `localhost`、`127.0.0.1`、主机名）；若 `/data/certs/fullchain.pem` 与 `/data/certs/privkey.pem` 存在则使用之；`SEPRIL_TLS=off` 时仅监听 HTTP，供反向代理终止 TLS 使用（此时需设置 `SEPRIL_TRUST_PROXY=1` 并保持 Secure Cookie 在生产反代场景正确）。
- 密码：Argon2id（`hash-wasm`，OWASP 推荐参数至少 `memorySize=19456KiB, iterations=2, parallelism=1`）。
- 会话令牌：256-bit CSPRNG，Cookie `HttpOnly; Secure; SameSite=Strict; Path=/`；服务端只存 SHA-256 摘要；支持退出登录与全部设备失效。
- 邀请码：管理员生成，单次使用、可设有效期、可吊销；注册接口与登录接口限流；首个管理员只能凭容器日志输出的一次性 bootstrap token 创建，使用后立即失效（持久化标记，重启不重复输出）。
- 安全响应头：严格 CSP（`default-src 'self'`，WASM 允许 `'wasm-unsafe-eval'`）、HSTS、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`。

### 3.2 端到端加密

- 每设备一个 Olm Account；服务端只保存公开的 identity key 与 one-time keys（补足机制由客户端在登录后调用 replenish）。
- 1:1 会话使用 Olm 会话（X3DH 建立，Double Ratchet 推进）。发送方为收件人的**每个活跃设备**分别生成信封。
- 服务器存储的信封是客户端产出的 Olm 密文；服务端不解析、不解密、不记录正文日志。
- 设备指纹通过 SAS 生成安全码（数字或 emoji 组合）供双方比对；任一设备 identity key 变化时，向对端设备显示密钥变更警告。
- 所有加密/解密代码只存在于 `apps/web` 客户端与测试代码中；`apps/server` 不得引入任何可解密消息的依赖。

### 3.3 附件（图片/视频/文件）

- 客户端为每个附件生成随机 256-bit 密钥，按 1 MiB 分块使用 XChaCha20-Poly1305 独立 nonce 加密，AAD 绑定 `attachmentId + chunkIndex + totalChunks`。
- 密文流式上传，服务端仅保存不可辨识的 blob（`/data/blobs`）；附件密钥、文件名、MIME、大小、时长、缩略图（单独加密）都放进 E2EE 消息体。
- 下载必须鉴权：只有消息参与者（密文信封所属的双方设备用户）可读取；`/data/blobs` 不直接对外提供静态访问。
- 单附件默认上限可配置 `SEPRIL_MAX_UPLOAD_MB`（默认 100）；消息过期、阅后即焚销毁或被撤回时级联删除 blob。

### 3.4 阅后即焚（Burn）

> 兜底清理：`view_once` 消息在首次 reveal 后 30 分钟（1800 秒）内客户端仍未调用 destroy 时，服务端强制硬删除密文与附件并广播 `message.expired`。

- 策略：`off`、`view_once`、`seconds`（3/5/10/30/60/自定义 1–86400）。
- 语义：消息到达时列表/推送只包含元数据（ID、类型、策略、发送者、时间），**不包含正文密文**；用户首次点击“点击查看”时客户端调用 reveal 接口获取密文并解密显示，服务端记录 `viewed_at` 并开始计时。
- `view_once`：关闭查看浮层后客户端调用 destroy，服务端立即删除密文与附件并通知双方设备删除本地副本。
- `seconds`：首次查看后 N 秒自动关闭；服务端最迟在 `viewed_at + N + 宽限(默认 30s)` 强制删除密文与附件，并推送销毁事件；客户端收到事件或本地计时到期后删除本地明文与缓存副本。
- 发送者撤回或被系统过期删除时，同样级联删除信封与附件并通知双方。
- 未查看的阅后即焚消息也受定时删除策略约束（两者独立）。

### 3.5 定时自动删除

- 保留策略：`forever`、`duration`（1m/5m/30m/1h/24h/7d/30d/自定义秒）、`at`（指定绝对时间）。
- 三个作用范围的优先级：单条消息 > 会话设置 > 全局设置。全局与会话默认是客户端本地偏好（按用户保存），发送时不可超过当前生效范围；单条消息可以更短。该“不得超过生效范围”的约束由客户端执行，服务端只校验单条消息 `retention` 自身的合法性。
- 发送接口提交保留策略参数，由服务端计算 `expires_at` 并校验合法范围；服务端定时清扫（每 15–30 秒）+ 读取时惰性过滤，到期硬删除消息信封、消息记录与附件 blob，并通过 WebSocket 广播 `message.expired`。
- 客户端在到期后删除 IndexedDB 中的本地副本；任何一方设备离线，重连后也应依据服务端事件/时间清理本地数据。

### 3.6 数据最小化

- 服务端日志仅记录请求方法、路径、状态码、耗时、错误类别，不记录请求体/响应体/密文/用户名密码。
- 数据库仅保存：账号、会话令牌摘要、邀请码、设备公钥、Olm 信封密文、消息元数据与策略、附件密文与归属关系。
- 前端不引用任何外链资源；所有依赖随镜像打包。

## 4. 目录与接口基线

```text
/
├─ apps/
│  ├─ server/           Fastify 服务：配置、TLS、DB 迁移、认证、邀请、设备密钥、
│  │                    消息/信封、阅后即焚、过期清理任务、附件 blob、WebSocket、静态资源
│  └─ web/              React SPA：登录/初始化/邀请注册、设备密钥与 Olm 客户端、
│                       会话列表与聊天页、附件加密上传下载、阅后即焚 UI、
│                       定时删除设置、安全码核验、IndexedDB 存储
├─ packages/shared/     协议类型、zod schema、常量（策略预设、错误码、WS 事件名）
├─ docs/                PLAN.md、ARCHITECTURE.md、SECURITY.md、DEPLOY.md、USAGE.md
├─ docker/              Dockerfile、entrypoint、docker-compose 示例
├─ scripts/             测试与冒烟脚本
├─ .github/workflows/   ci.yml、docker-publish.yml
├─ LICENSE
└─ package.json         workspaces 与统一脚本
```

REST 前缀 `/api`，核心端点（实现可按需细化，但语义不得缩水）：

- 初始化与认证：`POST /api/setup/admin`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`、`POST /api/auth/register`
- 邀请（管理员）：`POST /api/invites`、`GET /api/invites`、`DELETE /api/invites/:id`
- 用户与设备：`GET /api/users`、`POST /api/devices`、`GET /api/devices`、`POST /api/devices/keys/claim`、`POST /api/devices/:id/one-time-keys`、`DELETE /api/devices/:id`
- 消息：`GET /api/conversations`、`GET /api/conversations/:peerId/messages`、`POST /api/messages`、`POST /api/messages/:id/reveal`、`POST /api/messages/:id/destroy`、`DELETE /api/messages/:id`（撤回）
- 附件：`POST /api/attachments`、`GET /api/attachments/:id`
- 群聊：`POST/GET /api/groups`、`GET/PATCH /api/groups/:id`、`POST /api/groups/:id/members`、`DELETE /api/groups/:id/members/:userId`、`POST/GET /api/groups/:id/session-keys`、`POST/GET /api/groups/:id/messages`、`POST /api/groups/:id/messages/:messageId/reveal`、`POST /api/groups/:id/messages/:messageId/destroy`、`DELETE /api/groups/:id/messages/:messageId`（完整语义见 `docs/CONTRACT.md` 第 9 节）
- 健康检查：`GET /healthz`
- WebSocket：`/ws`（Cookie 鉴权；事件：`message.new`、`message.revealed`、`message.destroyed`、`message.expired`、`message.recalled`、`device.key_changed`、`presence`、`typing` 可选；群聊事件 `group.updated`、`group.deleted`、`group.message.new`、`group.message.revealed`、`group.message.destroyed`、`group.message.recalled`、`group.message.expired`、`group.session_key`）

## 5. 部署规格

- 镜像：`ghcr.io/hyrchen/sepril`（`latest`、`sha-<短sha>` 与版本标签）。
- 一键命令（README 首屏）：

```bash
docker run -d --name sepril --restart unless-stopped -p 8443:8443 -v sepril-data:/data ghcr.io/hyrchen/sepril:latest
```

- 端口 `8443`；持久化全部在 `/data`（`sepril.db`、`blobs/`、`certs/`；初始化完成前临时存在 `setup-token.txt`，初始化成功后删除）。
- 首次启动日志打印一次性管理员初始化凭证（`Setup token: ...`），并给出初始化地址；不接受默认密码。
- 健康检查：`GET /healthz`；容器 `HEALTHCHECK` 指向本机 8443（`SEPRIL_TLS=off` 时按监听协议自适应或跳过 TLS 校验）。
- GitHub Actions：
  - `ci.yml`：push / PR 触发，安装依赖、typecheck、lint、单元与集成测试、web 构建、server 构建；Docker 构建验证（不推送）。
  - `docker-publish.yml`：`main` 分支与 `v*` 标签触发，buildx 构建 `linux/amd64,linux/arm64` 并推送 GHCR（`latest`、`sha-<短sha>`、版本标签）。
- 环境变量：`SEPRIL_HOST`（默认 `0.0.0.0`）、`SEPRIL_PORT`（默认 8443）、`SEPRIL_DATA_DIR`（默认 `/data`）、`SEPRIL_TLS`（默认 `on`；`off` 供反代）、`SEPRIL_TRUST_PROXY`、`SEPRIL_MAX_UPLOAD_MB`（默认 100）、`SEPRIL_BURN_GRACE_SECONDS`（默认 30）、`SEPRIL_SESSION_DAYS`（默认 30）、`SEPRIL_EXPIRY_SWEEP_MS`（默认 20000）、`SEPRIL_WEB_DIR`。完整契约见 `docs/CONTRACT.md`（冻结版，冲突时以契约为准）。

## 6. 阶段拆分与验收（每个阶段验收通过后由主 agent 推送 `main`）

> 分工：开发任务 → OpenCode（As6.3）；批量测试、文档及其他小任务 → OpenCode（K3.2 Flash）；DeepSeek Harness 只负责主 agent 统筹，不再派发子任务。所有子 agent 不得执行 `git commit` / `git push`，改动交由主 agent 验收后统一提交。
>
> 派发原则：文件范围互不重叠、无硬依赖的任务并行派发；依赖 `packages/shared` 契约或会修改同一批文件的任务先冻结契约（见 `docs/CONTRACT.md`）或依次派发。

### 阶段 0：工程脚手架（开发）
- 验收：npm workspaces 可安装/构建/测试（空测试通过）；TypeScript 严格模式；ESLint + Prettier 配置；`.gitignore` 忽略 `node_modules`、`dist`、`.env`、数据目录；`packages/shared` 含协议常量与错误码骨架；CI 工作流可解析（不要求镜像发布）；README 占位。
- 重试上限：2 次。

### 阶段 1：服务端核心（开发）
- 范围：配置/环境变量、TLS 自签与自定义证书、SQLite 迁移、bootstrap 管理员、登录/退出/me、Argon2id、Cookie 会话、限流、邀请码、用户列表、设备密钥与 one-time keys、消息/信封存取、撤回、reveal/destroy/过期清扫、附件上传下载与归属鉴权、WebSocket 广播、静态资源服务、安全响应头、结构化脱敏日志、`/healthz`。
- 验收：`vitest` 单元 + 基于 `127.0.0.1` 随机端口的集成测试全部通过；覆盖：未授权访问拒绝、邀请码单次失效、限流生效、消息仅收发双方设备可读、过期后密文与 blob 被删除、阅后即焚 reveal→destroy 生命周期、撤回通知、附件归属校验、日志不包含密文/密码。
- 重试上限：3 次。

### 阶段 1b：群聊服务端扩展（开发；契约见 `docs/CONTRACT.md` 第 9 节）
- 范围：groups/group_members/group_session_keys/group_messages/group_message_attachments 表与迁移；群组 CRUD 与成员管理（owner 自动转移、上限 `SEPRIL_MAX_GROUP_MEMBERS`）；群会话密钥信封存取（按目标设备领取）；群消息发送/查询/reveal/destroy/撤回、过期清扫与阅后即焚宽限/兜底；群聊附件归属鉴权；群聊 WebSocket 事件广播；成员移除后立即拒绝访问。
- 验收：vitest 集成测试全部通过（群创建/加人/移除/退群/owner 转移/上限、非成员 404、会话密钥只发给当前成员设备、群消息密文仅成员可取、群阅后即焚共享计时与宽限删除、群撤回与过期级联删除附件、群事件广播）；`npm run lint/typecheck/test/build` 通过。
- 重试上限：3 次。

### 阶段 2：Web 客户端与端到端加密（开发，拆 2a / 2a-g / 2b-1 / 2b-2 / 2c 派发）
- 2a：加密内核与数据层——Olm 客户端封装（账号/one-time keys/会话建立/加解密/SAS 安全码）、附件分块加密/解密与缩略图加密、IndexedDB 存储层、API/WS 客户端；对应 vitest（Node 侧可直接测 Olm 与分块加解密）。
- 2a-g：群聊加密内核——Megolm 出站/入站群会话封装、群会话密钥经 Olm 1:1 分发（按 `/api/groups/:id` 成员设备生成信封）、成员变更轮换（新成员/被移除成员/退群触发）、入站会话持久化与解密、群消息载荷类型、群聊测试（三端群聊往返、加入前消息不可解、移除后新会话不可解、多发件设备互解）。
- 2b-1：UI 基础与账号流程——接入 **Tailwind CSS v4 + 限额 shadcn/ui**（组件以本地源码拷贝，Radix 原语，图标 `lucide-react`，系统字体栈，无外链资源）；设计 Token 与深浅色；**移动端与桌面端同等重要**：移动端（安全区 `env(safe-area-inset-*)`、`100dvh`、底部导航、触控目标 ≥44px、输入框字号 ≥16px 防缩放）与桌面端（侧栏、更宽的居中内容区、鼠标悬停/键盘可达性）都需完整设计；管理员初始化、登录、邀请注册页；登录后设备引导（创建 Olm 账号、上传 identityKey/one-time keys、本地保存设备身份）；设置页（设备列表与吊销、全局保留偏好、退出登录并清除本地数据）；PWA manifest 与图标；不实现群聊/私聊页面（留给 2b-2）。
- 2b-2：群聊为主聊天 UI 与 1:1 私聊——群聊列表（默认首页）与群聊页、建群/加人/移除/退群/改群名、群成员与设备、群消息文字/图片/视频（上传进度、视频播放、客户端图片压缩生成缩略图）、阅后即焚占位与查看浮层/倒计时、保留策略设置（全局/群聊/单条）、撤回、安全码（SAS）核验与密钥变更提示、1:1 私聊页复用同一聊天组件；移动端（单栏切换/底部输入栏/安全区/长按菜单/全屏图片视频查看）与桌面端（左右双栏/右键或悬浮菜单/快捷键/拖拽上传）同等打磨。
- 2c：1:1 私聊与群聊联调修正（如前端构建/联调遗留问题），确保两条链路都可用。
- 验收：`npm run build` 成功；加密内核单测通过（Olm 双端往返/乱序/重放/安全码一致、分块附件加解密与篡改检测、Megolm 群聊三端往返、成员变更轮换/加入前消息不可解）；浏览器（Playwright 可用时）或本地脚本验证：多用户注册→建群→群聊收发生效（含移动端视口检查）；不可用浏览器自动化时以 API+加密内核集成测试替代并在报告中说明。
- 重试上限：3 次。

### 阶段 3：Docker 与 CI/CD（开发）
- 验收：`docker build` 成功（根目录 `docker/Dockerfile`）；容器以 `127.0.0.1:8443` 启动后 `curl -k https://127.0.0.1:8443/healthz` 返回 200；日志出现一次性 Setup token 且重启后不再输出；`/data` 持久化重启数据不丢；`SEPRIL_TLS=off` 模式可用；CI 工作流通过；GHCR 发布工作流配置完成（首次推送由主 agent 触发 main 后观察）。
- 重试上限：2 次。

### 阶段 4：批量测试与修复（测试 + 开发）
- 测试 agent 负责编写并运行：API 全流程集成测试、加密与附件分块边界测试、过期/宽限期/阅后即焚时序测试（使用可注入时钟或短时延）、并发与限流、异常输入 fuzz 冒烟、Docker 冒烟脚本；输出缺陷清单（复现步骤、期望/实际、证据）。
- 开发 agent 修复缺陷；测试复验。
- 验收：全部测试通过，Docker 冒烟通过，无 P0/P1 缺陷遗留。
- 重试上限：测试 2 次 / 修复 3 次。

### 阶段 5：文档与收尾（文档）
- 产出：`README.md`（定位、一键部署、初始化流程、截图占位/说明、安全边界声明）、`docs/ARCHITECTURE.md`、`docs/SECURITY.md`（威胁模型、加密方案、已知边界：终端失陷/恶意服务器篡改前端 JS）、`docs/DEPLOY.md`（自签/自定义证书/反代/环境变量/备份/升级）、`docs/USAGE.md`（阅后即焚与定时删除操作说明）、`CHANGELOG.md`。
- 验收：文档与实现一致（命令、变量名、端点、策略取值逐项核对），中文行文，无夸大安全承诺。
- 重试上限：1 次。

### 阶段 6：最终验收（主 agent）
- 主 agent 全量跑：安装、typecheck、测试、构建、Docker 冒烟、`git status` 干净；核对阶段清单；推送最终 main。

## 7. 协作约束（所有子 agent 必读）

- 工作区：`C:\Users\Sunny\Sepril`；分支 `main`。
- **禁止**执行 `git commit` / `git push` / 修改 `.git`；禁止改动无关文件。
- npm 缓存必须指向工作区外可写临时目录，例如 PowerShell 先执行：
  `$env:npm_config_cache = Join-Path $env:TEMP 'npm-cache-sepril'`（直接使用默认 AppData 缓存会因沙箱 EPERM 失败）。
- git 命令需先执行 `$env:GIT_CONFIG_KEY_0='credential.helper'`（本机环境缺该键），但子 agent 通常无需使用 git。
- 本地测试服务器只监听 `127.0.0.1`。
- 交付报告必须包含：改动文件清单、执行的验证命令与结果、未完成项/已知风险。

### 7.1 派发与模型约定

- `delegate_to_agent` 工具只能指定 `agent_type`（`open_code`），**不支持显式指定模型**；子会话默认模型由 OpenCode 侧配置决定（本机默认解析为 vti-20 K3.2 Flash）。
- 约定：开发类任务使用 **VTI Astra（vti-19）**；测试、冒烟脚本、文档及其他小任务使用 **K3.2 Flash（vti-20）**。DeepSeek Harness 不接收子任务。
- 主 agent 派发时在任务文本首行标注 `【期望模型：VTI Astra (vti-19)】` 或 `【期望模型：K3.2 Flash (vti-20)】`，派发后核对子会话实际模型；若不符，由用户在界面切换或由主 agent 更正记录。

### 7.2 派发记录

| 子会话 | 任务 | agent_type | 期望模型 | 实际/处理 |
|---|---|---|---|---|
| #25 | 阶段 0 工程脚手架 | open_code | 未标注（历史原因，默认模型） | 已验收推送 `01f2a2c` |
| #26 | 阶段 1 服务端核心 | open_code | VTI Astra (vti-19) | 首次派发用了默认模型 vti-20，已由用户在界面切换为 vti-19（继续当前工作） |
| #29 | 阶段 4 前置：黑盒测试与 Docker 冒烟脚本 | open_code | K3.2 Flash (vti-20) | 按约定 |
| #30 | 文档初稿（README/ARCHITECTURE/SECURITY/DEPLOY/USAGE/CHANGELOG） | deepseek | 文档（旧分工） | 分工调整前派发且已完成；后续文档修订改由 K3.2 Flash (vti-20) |
| #31 | 阶段 2a Web 加密内核与数据层 | open_code | VTI Astra (vti-19) | 首次派发用了默认模型 vti-20，已由用户在界面切换为 vti-19（继续当前工作） |
| #34 | 阶段 1b 群聊服务端扩展 | open_code | VTI Astra (vti-19) | 已完成并验收推送：服务端 20 项测试 + 黑盒 01–09 全过 |
| #35 | 阶段 2a-g 群聊加密内核（Megolm） | open_code | VTI Astra (vti-19) | 已完成并验收推送：core 17 项测试通过 |
| #36 / #41 | 阶段 3 Docker 与 CI/CD + 代理复验 | open_code | VTI Astra (vti-19) / K3.2 Flash (vti-20) | 配置已落盘但镜像构建被本机环境阻塞：Kiri 代理可拉取基础镜像，但 `kiri-build` BuildKit 解析 Docker Hub 元数据超时且容器无法访问 `host.docker.internal:7890`（ECONNREFUSED）；暂不提交，待 Kiri 守护进程/BuildKit 代理可用后复验 |
| #37 | 阶段 2b-1 UI 基础与账号流程（Tailwind CSS v4 + 限额 shadcn/ui，移动端与桌面端同等重要） | open_code | VTI Astra (vti-19) | 运行中（收尾）：页面与入口已写完，正在做布局冒烟 |
| #42 | 阶段 2b-2 群聊为主的聊天 UI 与 1:1 私聊 | open_code | VTI Astra (vti-19) | 运行中：范围 `apps/web/src/features/chat/**`，完成后由主 agent 接入 Shell |
| 待派发 | 群聊黑盒测试扩展（`tests/blackbox/09-groups.mjs`） | open_code | K3.2 Flash (vti-20) | 已冻结 `docs/CONTRACT.md` 第 9 节，可先行编写 |
| 待派发 | 文档按“群聊为主”更新（README、ARCHITECTURE、SECURITY、DEPLOY、USAGE、CHANGELOG） | open_code | K3.2 Flash (vti-20) | 可先行更新，阶段 5 再对照实现核对 |

> 需求变更（2026-12-30）：用户确认需要群聊且以群聊为主要场景（小规模群），因此将群聊从 P1 提升为 P0 首要能力；1:1 私聊保留。契约新增 `docs/CONTRACT.md` 第 9 节。

## 8. 参考项目对比与取舍（2026-12-30）

- **NodeCrypt**（shuaiplus/NodeCrypt，ISC，~959 stars）：纯 Web、零知识，但定位是**无账号、无持久化的临时房间聊天**；后端为 Cloudflare Workers/Durable Objects 或 Node + nginx；自研三层加密（RSA-2048 服务器身份、P-384 ECDH 客户端-服务器传输层、Curve25519 ECDH + ChaCha20 客户端间，房间密码 `SHA256(password)` 与共享密钥 XOR）；无历史消息、无离线投递、无阅后即焚/定时删除、无设备核验（无安全码）、无 Ratchet 前向保密；前端使用纯 JS 旧密码库（elliptic、aes-js、js-chacha20）。
- **ChatCrypt**（chatcrypt.com）：NodeCrypt 描述的同源早期服务形态，源码未公开（仅按请求提供），页面含 Google Analytics/doubleclick；同样为匿名、无存储、房间口令驱动的临时群聊。
- **取舍结论**：
  1. **不采用**其密码学方案：自研多层包装、密码做静态 XOR 因子、静态 ECDH 无 Ratchet、纯 JS 密码库均弱于已确定的 Olm（X3DH + Double Ratchet）+ libsodium XChaCha20-Poly1305 + WebCrypto；也不复制其代码（无必要且会引入旧实现）。
  2. **不采用**其“无持久化房间”模型：Sepril 的核心差异是私域账号 + 邀请制 + 设备密钥 + 密文历史 + 服务端强制的阅后即焚与定时删除 + 单容器自托管 TLS。
  3. **可借鉴的工程/体验思路（由开发在阶段 2b 评估实现）**：图片发送前在客户端压缩并生成缩略图（Canvas 重编码同时可去除 EXIF，需在文档说明；视频不重编码）；上传进度与分块传输体验；移动端优先的简洁聊天界面与端到端连接状态提示。
  4. **不引入**服务器 RSA 身份签名/传输层二次加密：其威胁模型面向“可安装根证书的透明代理”，Sepril 由 TLS 1.3 + E2EE + 安全码核验覆盖，额外层不解决恶意服务器篡改前端 JS 的问题。
