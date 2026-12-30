# 架构说明

本文说明 Sepril 的整体组件、目录结构、关键数据流（以群聊为主，含 1:1 补充）、数据表语义与技术选型理由。接口、配置与表结构的权威定义以 [docs/CONTRACT.md](CONTRACT.md)（尤其第 9 节群聊契约）为准，需求范围与阶段拆分见 [docs/PLAN.md](PLAN.md)。

> 实现进度说明：群聊契约已冻结；阶段 1b（群聊服务端扩展）、阶段 2a-g（Megolm 群加密内核）与阶段 2b（群聊为主 UI）按契约实施。下文描述目标架构与冻结契约行为；尚未落地的模块在目录结构一节单独标注。

## 1. 组件图

```text
┌──────────────────────────── 浏览器（每台设备独立） ────────────────────────────┐
│  React SPA (apps/web)                                                        │
│  ├─ 登录 / 初始化 / 邀请注册界面                                              │
│  ├─ 群聊列表与群聊页（首要入口）、群管理、1:1 会话页（复用聊天组件）           │
│  ├─ Megolm 封装（OutboundGroupSession / InboundGroupSession）：群消息加解密   │
│  ├─ Olm 客户端（@matrix-org/olm WASM）：设备身份、X3DH、Double Ratchet、SAS   │
│  │    └─ 承载群会话密钥的 1:1 加密分发与解密、1:1 私聊信封加解密               │
│  ├─ 附件加密（libsodium-wrappers-sumo，XChaCha20-Poly1305，1 MiB 分块）        │
│  ├─ IndexedDB（idb）：本设备会话密钥与入站会话状态、明文副本、设备密钥         │
│  └─ REST/WebSocket 客户端（/api/*、/ws，携带会话 Cookie、客户端头与设备头）    │
└───────────────────────────────────┬──────────────────────────────────────────┘
                                    │ HTTPS（TLS 1.3，默认自签或反代终止）
                                    │ 上行：群消息单份 Megolm 密文 / 1:1 Olm 信封、
                                    │       Olm 加密的群会话密钥信封、分块密文附件、元数据
                                    │ 下行：元数据、单份密文或收件设备信封、密文 blob、WS 事件
┌───────────────────────────────────▼──────────────────────────────────────────┐
│  服务端单进程 Fastify (apps/server)                                          │
│  ├─ 认证与账号：bootstrap 初始化、Argon2id 密码校验、Cookie 会话、邀请码      │
│  ├─ 设备与密钥：设备公钥、one-time keys 发放（claim）                         │
│  ├─ 群聊：群组/成员 CRUD、owner 转移与上限校验、群会话密钥信封存取（按设备）、 │
│  │       群消息单份密文存取、群阅后即焚 reveal/destroy、撤回、过期清扫         │
│  ├─ 1:1 消息：按收件设备的密文信封存取、撤回、阅后即焚、过期清扫              │
│  ├─ 附件：流式接收/返回密文 blob，归属、1:1 参与者或当前群成员鉴权            │
│  ├─ WebSocket：/ws Cookie 鉴权，事件广播（通知事件不含消息密文）              │
│  ├─ 静态资源：apps/web/dist，SPA fallback，安全响应头                         │
│  └─ 脱敏日志：仅方法/路径（去 query）/状态码/耗时/错误类别                    │
│                         │                                                    │
│            ┌────────────┴─────────────┐                                      │
│            ▼                          ▼                                      │
│   SQLite（WAL，sepril.db）      文件系统 /data                                │
│   账号、会话、邀请、设备公钥、    blobs/（密文附件）                          │
│   1:1 信封、群会话密钥 Olm 信封、 certs/（自签或自定义证书）                  │
│   群/成员/群消息元数据与密文、    setup-token.txt（初始化完成前）             │
│   附件密文记录与归属关联                                                     │
└──────────────────────────────────────────────────────────────────────────────┘
```

关键不变量：

- 所有消息加解密逻辑（Olm、Megolm、附件加密）只存在于 `apps/web` 客户端与测试代码中；`apps/server` 不引入可解密消息的依赖。
- 服务端不解析、不解密消息内容或群会话密钥信封，也不在日志中记录请求体、响应体、密文、密码或令牌明文。WebSocket 通知事件只携带元数据或定位 ID，不携带消息密文（`group.session_key` 同样不含密文，由客户端通过 REST 拉取自己的信封）。
- `/data/blobs` 不直接对外提供静态访问，附件下载必须经过鉴权接口；群附件仅发送者与当前群成员可读，被移除/退群成员立即失去访问权限。

## 2. 目录结构

当前工作区实际结构与规划补充如下（以仓库实际文件为准）：

```text
/
├─ apps/
│  ├─ server/            Fastify 服务（@sepril/server）
│  │  └─ src/            index.ts（路由与业务）、config.ts、db.ts（SQLite 迁移）、
│  │                     tls.ts、ws.ts、logger.ts、errors.ts 及测试文件
│  ├─ web/               React SPA（@sepril/web，Vite 构建）
│  │  └─ src/            main.tsx 入口；core/ 下为加密与数据层（olm.ts、attachments.ts、
│  │                     policy.ts、api 客户端等，按阶段 2a/2a-g 扩展 Megolm 与群 API）
│  └─ （各包构建产物位于各自 dist/）
├─ packages/
│  └─ shared/            共享协议类型、zod schema、常量（策略预设、错误码、WS 事件名）
├─ docs/                 PLAN.md、CONTRACT.md、ARCHITECTURE.md、SECURITY.md、DEPLOY.md、USAGE.md
├─ scripts/              docker-smoke.sh、docker-smoke.ps1 等冒烟脚本
├─ tests/                黑盒测试（tests/blackbox/，含 01–09 脚本，09-groups.mjs 覆盖群聊契约）
├─ .github/workflows/    ci.yml（当前执行 lint、typecheck、test、build）
├─ LICENSE
└─ package.json          npm workspaces 与统一 build / typecheck / test / lint 脚本
```

按 PLAN 第 4、5 节规划、将在后续阶段补齐的目录/文件（当前仓库尚未创建）：

- `docker/`：`Dockerfile`、entrypoint、docker-compose 示例（阶段 3 交付；PLAN 第 4 节目录约定中 Web 阶段说明为 Olm，阶段 2 起同步包含 Megolm 与群聊界面）。
- `.github/workflows/docker-publish.yml`：多架构镜像构建与推送 GHCR（阶段 3 交付）。
- `apps/server` 的群聊路由/迁移扩展（阶段 1b）与 `apps/web` 的 Megolm 群会话封装、群聊页面组件（阶段 2a-g / 2b）。

模块边界：

- `packages/shared`：前后端共同引用的纯 TypeScript 定义，包括用户名/密码规则、阅后即焚与保留策略 schema 及预设、API 请求/响应类型、错误码常量、WebSocket 事件名。群聊相关常量（如 `GROUP_LIMIT_EXCEEDED`、群 WS 事件名与群接口 schema）由阶段 1b 按 CONTRACT 第 9 节纳入共享包，契约语义以 `docs/CONTRACT.md` 为准。该包不包含任何加解密实现。
- `apps/server`：REST 前缀 `/api`，WebSocket 路径 `/ws`，健康检查 `/healthz`，其余 GET 走 SPA 静态资源。全部数据持久化在 `$SEPRIL_DATA_DIR`（默认 `/data`）。
- `apps/web`：纯 SPA 静态产物，由服务端同一进程提供；所有 Olm/Megolm/附件加解密、IndexedDB 存储、密钥轮换与消息状态管理在浏览器中完成。界面信息架构以群聊列表与群聊页为首要入口，1:1 私聊复用同一聊天组件。

## 3. 关键数据流

### 3.1 首次初始化与注册

1. **管理员初始化**：无管理员时，服务端启动生成一次性 bootstrap token，打印到 stdout `Setup token: <token>` 并写入 `$SEPRIL_DATA_DIR/setup-token.txt`。管理员在页面输入 token、用户名、密码，客户端调用 `POST /api/setup/admin`；成功后服务端返回用户信息并下发会话 Cookie，删除 `setup-token.txt` 并清除初始化标记，重启不再输出。
2. **管理员生成邀请**：`POST /api/invites` 生成单次可用邀请码（`expiresInSeconds` 默认 `604800` 秒，上限 `2592000` 秒）；`GET /api/invites` 查看使用情况，`DELETE /api/invites/:id` 吊销未使用邀请。
3. **邀请注册**：受邀者在注册页提交邀请码、用户名与密码，调用 `POST /api/auth/register`；服务端原子消费邀请码并创建普通用户，返回用户信息并设置会话 Cookie。邀请无效/过期/已用返回 `400 INVITE_INVALID`，重名返回 `409 USERNAME_TAKEN`。
4. **进入群聊**：系统账号邀请码用于“注册平台账号”；群成员资格由群主通过 `POST /api/groups` 的 `memberIds` 或 `POST /api/groups/:id/members` 在已注册用户中直接添加，没有单独的群邀请链接契约。

### 3.2 设备注册与密钥发布

1. 浏览器首次登录后，在本地生成该设备的 Olm Account，得到 identity key 与一批 one-time keys。
2. 客户端调用 `POST /api/devices` 上传设备名称、identity key 与 1–100 个 one-time keys；服务端返回设备 ID。客户端后续需要设备上下文的请求在请求头 `x-sepril-device-id` 中携带该设备 ID。
3. 登录后的客户端通过 `POST /api/devices/:id/one-time-keys` 补充未领取的 one-time keys（未领取池上限 100）。
4. 建立 Olm 1:1 会话（用于 1:1 消息或分发群会话密钥）时，客户端调用 `POST /api/devices/keys/claim`，为目标设备原子领取未领取的 one-time key（每次每设备至多一个，池空时返回 `null`）。
5. 设备注册与删除（`DELETE /api/devices/:id`）会广播 `device.key_changed`，携带 `reason: 'device_added' | 'device_removed'`，用于密钥变更告警。SAS 安全码基于设备 Olm 身份密钥生成，在群聊与 1:1 中同样适用。

### 3.3 群聊数据流（首要场景）

#### 3.3.1 群组与成员管理

- 建群：`POST /api/groups`，请求 `{name, memberIds?}`（`name` 为 1–64 字符，`memberIds` 为已存在用户 ID，服务端去重），创建者自动成为 `owner` 并加入成员列表。成员总人数（含 owner）超过 `SEPRIL_MAX_GROUP_MEMBERS`（默认 50）时返回 `400 GROUP_LIMIT_EXCEEDED`。
- 角色与权限：v1 业务上只区分 `owner` 与普通成员（`member`）。契约类型中虽保留 `owner | admin | member` 角色字段，但 v1 不做管理员分级，仅 `owner` 可改群名（`PATCH /api/groups/:id`）和添加/移除成员（`POST /api/groups/:id/members`、`DELETE /api/groups/:id/members/:userId`）。
- 退群与移除：任意成员可调用 `DELETE /api/groups/:id/members/:userId` 删除自己（退群）；删除他人仅限 `owner`。
  - owner 退群时，服务端自动把 `owner` 转给最早加入的剩余成员（`joinedAt` 最早的剩余成员）。
  - 若成员全部离开导致群为空，服务端删除该群并返回 `204`，向原成员广播 `group.deleted`；否则返回 `200 {group}` 并广播 `group.updated`。
  - 契约文字说明 owner“可转让或离开时自动转移”，但当前冻结契约未定义独立的主动转让 REST 端点；主动退出转移走上述退群路径。
- 可见性：非群成员访问任何 `/api/groups/:id...` 接口均返回 `404 NOT_FOUND`（不泄露群是否存在）；普通成员执行仅 owner 可做的管理操作会被拒绝（如 403，成员校验失败仍为 404）。

#### 3.3.2 群会话密钥分发与轮换（Megolm + Olm）

1. 每台发送设备为每个群维护一个 Megolm `OutboundGroupSession`，生成群会话密钥（session key，`sessionId` 标识会话）。接收端使用对应的 `InboundGroupSession`（凭 `sessionId` 与发送方设备对应关系管理）解密。
2. **首次分发/补充分发**：发送设备获取群内成员的设备和公钥（`GET /api/groups/:id` 的 `members[].devices` 或 `GET /api/users`），通过已有（或经 claim 建立的）Olm 1:1 会话，把群会话密钥分别加密成面向目标设备的 Olm 信封 `{recipientDeviceId, olmType, ciphertext}`，调用 `POST /api/groups/:id/session-keys` 上传。信封目标设备必须是当前群成员的设备，且不得包含发送设备自身（`senderDeviceId`）；否则返回 `400` 或 `403`。
3. 服务端把信封存入 `group_session_keys`（只存 Olm 密文，不解密），并向目标设备所属用户广播 `group.session_key`（不含密文）。
4. 接收设备通过 `GET /api/groups/:id/session-keys`（携带 `x-sepril-device-id`）拉取仅发给本设备的信封，用本设备的 Olm `Session` 解密得到群会话密钥并导入 `InboundGroupSession`（连同入站会话持久化到 IndexedDB）。
5. **成员变更轮换**：新成员加入、成员被移除或主动退群触发 `group.updated`（成员变更）后，客户端（在线成员的发送设备）应创建新的 Megolm 出站会话，仅向当前仍在群内的成员设备重新分发新会话密钥；被移除/退群成员的设备不再收到新密钥。`group.session_key` 接口对非当前群成员返回 `404`。
6. **历史边界**：
   - 新加入成员只有加入之后新分发、新轮换的会话密钥，无法解密加入前的历史消息密文（v1 不做历史密钥重发；契约提及“除非客户端显式重新分发”，但 v1 产品范围明确不做历史共享，见 PLAN 1.2 与 2a-g）。
   - v1 不重写历史密文。成员被移除前已拉取到本地、且本设备持有对应旧会话密钥的消息，仍可在该设备本地解密查看；已同步到该设备的旧明文同样会留存。服务端从移除生效时刻起拒绝其再拉取群消息、群密钥与群附件。

#### 3.3.3 群消息收发

1. 发送端客户端（当前群成员设备）用本设备的 `OutboundGroupSession` 对包含正文/附件信息的群消息载荷加密，产出**单份** Megolm 密文 `ciphertext` 与 `sessionId`。
2. 若包含图片/视频附件，先按 3.6 完成分块加密上传得到 `attachmentId` 列表；附件密钥、文件名、MIME、大小、时长与加密缩略图等放在 Megolm 加密的消息体中。
3. 客户端调用 `POST /api/groups/:id/messages`（需 `x-sepril-device-id` 且 `body.senderDeviceId` 与之匹配），提交 `sessionId`、`ciphertext`、`burn`、`retention`、`attachmentIds`。服务端校验群成员身份、设备归属、附件归属与单条策略合法性，计算 `expiresAt`，在 `group_messages` 中**只存一份密文**及元数据，并在 `group_message_attachments` 中记录绑定关系。
4. 服务端向当前群成员广播 `group.message.new`（仅元数据，不含密文）。
5. 群成员设备调用 `GET /api/groups/:id/messages?before=&limit=` 拉取历史（按时间倒序，支持 `before` 游标与 `limit` 数量；CONTRACT 9.3 未单独列出群 `limit` 数值范围，默认与上限以服务端实现为准，1:1 契约为 `1..100`、默认 `50`）：
   - 非阅后即焚消息返回 `ciphertext`（单份群密文），本设备用对应的 `InboundGroupSession` 解密；若本设备尚未拿到该 `sessionId` 的密钥，需先同步 `session-keys` 或稍后重试。
   - 阅后即焚消息 `ciphertext` 恒为 `null`，必须调用 reveal 接口获取。
   - 已销毁、已撤回或已过期的消息不返回可用密文（过期消息不返回）。

#### 3.3.4 群阅后即焚：群内共享计时与共享销毁

群聊的 `burn` 策略取值与 1:1 相同（`off`、`view_once`、`seconds` 1–86400 秒），但计时与销毁状态在**全群范围共享**，而非每个接收者独立：

1. 初始列表与 `group.message.new` 均不含密文，群成员界面默认隐藏内容。
2. **任一**当前群成员设备调用 `POST /api/groups/:id/messages/:messageId/reveal` 时，若为首次 reveal，服务端写入全局唯一的 `revealedAt`（群内所有成员共享这一时间基准），并向群成员广播 `group.message.revealed`。重复 reveal 幂等返回 200，不覆盖 `revealedAt`。
3. reveal 返回 `{ciphertext, sessionId, revealedAt, burn, destroyAt}`：`seconds` 模式 `destroyAt = revealedAt + seconds`，`view_once` 为 `null`。未抢到首次 reveal 的群成员之后调用 reveal 也会拿到密文与同一个 `revealedAt`/`destroyAt`，因此倒计时起点对其他成员可能已经流逝。
4. **销毁条件（任一满足即全群不可再看）**：
   - `view_once`：任一成员设备在查看后调用 `POST /api/groups/:id/messages/:messageId/destroy`（契约接口由任一满足权限的群成员设备调用即生效），服务端立即置 `destroyed`、删除密文与附件 blob，广播 `group.message.destroyed`，返回 `204`（幂等）；或距首次 `revealedAt` 满 1800 秒触发服务端兜底硬删除。
   - `seconds`：服务端最迟在 `revealedAt + seconds + SEPRIL_BURN_GRACE_SECONDS`（默认宽限 30 秒）强制硬删除密文与附件并广播 `group.message.expired`；各成员客户端按本地时钟与共享 `destroyAt` 关闭查看浮层并清理本地明文/缓存。
   - 定时过期（`expiresAt <= now`）或发送者撤回同样会让消息对全群失效。
5. 消息一旦销毁/撤回/过期，所有成员再调用 reveal 均返回 `409 MESSAGE_GONE`；已被移除的成员此前即使已 reveal 过，也不再能通过群接口获取内容。

#### 3.3.5 群撤回与定时过期清扫

- **撤回**：仅消息发送者本人可调用 `DELETE /api/groups/:id/messages/:messageId`（群主也无权代他人撤回）。服务端置 `recalled`、删除密文与附件 blob 及绑定记录，广播 `group.message.recalled`，返回 `204`（已撤回重复调用按实现幂等处理）。各成员客户端收到事件或刷新后删除本地明文副本。
- **定时过期**：
  - 服务端按 `SEPRIL_EXPIRY_SWEEP_MS`（默认 `20000` ms）定时清扫，并在读取时做惰性过滤；已过期消息不返回。
  - 清理条件：`expiresAt <= now`，或 `burn.mode = 'seconds' && revealedAt + seconds + SEPRIL_BURN_GRACE_SECONDS <= now`，或 `burn.mode = 'view_once' && revealedAt + 1800s <= now`。
  - 清理动作：硬删除群消息行（或 1:1 消息行与信封）、关联附件 blob 与绑定记录，并广播 `group.message.expired`（1:1 为 `message.expired`）。
  - 未被任何消息绑定的孤儿附件超过 24 小时后一并清理（群附件的孤儿判定关联方式以阶段 1b 迁移实现与 CONTRACT 9.4/9.5 对齐为准）。
- **保留策略**：`retention` 为 `{mode:'forever'}`、`{mode:'duration', seconds}`（正整数秒，上限 10 年）或 `{mode:'at', at}`（ISO 时间，必须为未来时间）；服务端据此计算 `expiresAt`（`forever` 为 `null`）。全局/会话/单条三级作用范围由客户端本地偏好管理，优先级为单条消息 > 会话（群或 1:1）设置 > 全局设置；“不得超过生效范围”由客户端在发送前执行，服务端只校验单条消息 `retention` 合法性。

### 3.4 1:1 私聊数据流（补充场景）

1. 发送端客户端为收件人的目标活跃设备分别用 Olm 1:1 会话（X3DH 建立、Double Ratchet 推进）加密同一内容，生成多个信封 `{recipientDeviceId, olmType, ciphertext}`（`recipientDeviceId` 必须属于 `toUserId` 且不重复）。
2. 客户端调用 `POST /api/messages` 提交 `toUserId`、`senderDeviceId`（等于 `x-sepril-device-id`）、`burn`、`retention`、`envelopes`、`attachmentIds`。服务端在 `messages` 与 `message_envelopes` 中保存元数据与按收件设备划分的信封。
3. 服务端向收件人广播 `message.new`（不含密文）。收件设备通过 `GET /api/conversations` 与 `GET /api/conversations/:peerId/messages` 拉取：`envelope` 仅在非阅后即焚消息且请求设备为收件设备时返回；发送方向与阅后即焚消息均为 `null`。
4. 1:1 的 reveal / destroy / 撤回 / 过期清扫接口为 `POST /api/messages/:id/reveal`、`POST /api/messages/:id/destroy`、`DELETE /api/messages/:id`，语义与群聊对应接口的差异在于：1:1 的计时针对收件人（单个接收方用户）而非一个群；reveal/destroy 要求请求设备为收件设备且有对应信封，首次 reveal 只向发送者广播 `message.revealed`。1:1 的 `view_once` 同样受 `revealedAt + 1800s` 兜底清理约束。

### 3.5 附件分块加密上传与下载

- 发送端为每个附件生成随机 256-bit 密钥，将明文按 1 MiB 分块，每块使用 XChaCha20-Poly1305 独立 nonce 加密，AAD 绑定 `attachmentId + chunkIndex + totalChunks`。
- 缩略图使用独立密钥单独加密，与附件密钥、文件名、MIME、大小、时长等元数据一起放入 E2EE 消息体（群聊放在 Megolm 密文内，1:1 放在 Olm 信封内），服务端不可见。
- 上传：客户端调用 `POST /api/attachments`（`Content-Type: application/octet-stream`，携带 `x-sepril-device-id`）流式上送密文字节；0 字节返回 `400`，超过 `SEPRIL_MAX_UPLOAD_MB`（默认 100 MB）返回 `413 PAYLOAD_TOO_LARGE`；成功返回 `201 {id, size}`。附件 ID 随后随 `POST /api/groups/:id/messages`（群消息）或 `POST /api/messages`（1:1）的 `attachmentIds` 绑定到消息。
- 下载：客户端调用 `GET /api/attachments/:id`（不强制 `x-sepril-device-id`）。权限为：
  - 1:1：附件所有者或引用该附件的 1:1 消息参与者（发送者/接收者）。
  - 群聊：附件发送者（所有者）或引用该附件的群消息的**当前群成员**。成员被移除或退群后，服务端立即拒绝其读取该群附件。
  - 无权访问返回 `404`；响应为 `application/octet-stream` 且 `Cache-Control: no-store`。
- 清理：消息销毁、撤回或过期时级联删除对应 blob 与记录。

### 3.6 REST 端点概览

通用约定（CONTRACT 第 0、9 节）：

- 所有非 GET 请求（含全部群接口的非 GET 请求）必须携带 `x-sepril-client: web`，否则 `403 CSRF_REJECTED`。
- 标注“设备头”的接口必须携带 `x-sepril-device-id` 且该设备属于当前登录用户，否则 `403 DEVICE_MISMATCH`。
- 错误响应统一为 `{error:{code,message}}`。除 CONTRACT 第 0 节通用错误码外，群人数超限返回 `400 GROUP_LIMIT_EXCEEDED`；非群成员访问群接口一律 `404 NOT_FOUND`。
- 下表仅列概览，精确请求/响应字段以 [docs/CONTRACT.md](CONTRACT.md) 为准。

**群聊（CONTRACT 第 9 节）**

| 方法与路径 | 权限 / 请求头 | 说明 |
|---|---|---|
| `POST /api/groups` | 登录 | `{name(1–64), memberIds?}` → `201 {group}`；创建者为 `owner` 并自动加入；人数超限 `400 GROUP_LIMIT_EXCEEDED` |
| `GET /api/groups` | 登录 | 仅返回自己所在的群 → `200 {groups:[{id,name,ownerId,createdAt,memberCount,lastMessageAt}]}`，按 `lastMessageAt` 倒序 |
| `GET /api/groups/:id` | 群成员 | `200 {group:{id,name,ownerId,createdAt,members:[{userId,username,role,joinedAt,devices:[...]}]}}`；非成员 `404` |
| `PATCH /api/groups/:id` | 仅 owner | `{name}` → `200 {group}`；广播 `group.updated` |
| `POST /api/groups/:id/members` | 仅 owner | `{userIds:[...]}` → `200 {group}`；超上限 `400 GROUP_LIMIT_EXCEEDED`；广播 `group.updated` |
| `DELETE /api/groups/:id/members/:userId` | owner 或本人（退群） | → `200 {group}`；群空被删除时 `204`。owner 退群自动转移给最早加入的剩余成员；广播 `group.updated` / `group.deleted` |
| `POST /api/groups/:id/session-keys` | 群成员 + 设备头（= `senderDeviceId`） | `{senderDeviceId, sessionId, envelopes:[{recipientDeviceId, olmType(0\|1), ciphertext}]}`；`recipientDeviceId` 为当前群成员的非自身设备 → `201 {stored}`；向目标设备所属用户广播 `group.session_key`（不含密文） |
| `GET /api/groups/:id/session-keys` | 群成员 + 设备头 | 仅返回发给请求设备的信封 → `200 {sessionKeys:[{id,sessionId,senderDeviceId,olmType,ciphertext,createdAt}]}`；非成员 `404` |
| `POST /api/groups/:id/messages` | 群成员 + 设备头 | `{senderDeviceId, sessionId, ciphertext, burn, retention, attachmentIds?}` → `201 {message}`；广播 `group.message.new`（不含密文） |
| `GET /api/groups/:id/messages?before=&limit=` | 群成员 + 设备头 | `200 {messages:[...]}`（按时间倒序）；阅后即焚 `ciphertext` 恒为 `null`；已过期不返回；非成员 `404` |
| `POST /api/groups/:id/messages/:messageId/reveal` | 群成员 + 设备头 | 仅阅后即焚；首次写全群共享 `revealedAt`，重复幂等 → `200 {ciphertext,sessionId,revealedAt,burn,destroyAt}`；已销毁/撤回/过期 `409 MESSAGE_GONE`；首次广播 `group.message.revealed` |
| `POST /api/groups/:id/messages/:messageId/destroy` | 群成员 + 设备头 | 销毁群阅后即焚消息：删除密文与附件 blob，广播 `group.message.destroyed`，`204`（幂等） |
| `DELETE /api/groups/:id/messages/:messageId` | 消息发送者本人 | 撤回：删除密文与附件 blob，广播 `group.message.recalled`，`204` |

**账号、设备、1:1 消息、附件与系统（CONTRACT 第 2–7 节）**

- 初始化与认证：`POST /api/setup/admin`、`POST /api/auth/login`、`POST /api/auth/logout`、`GET /api/auth/me`、`POST /api/auth/register`。
- 邀请（仅管理员）：`POST /api/invites`、`GET /api/invites`、`DELETE /api/invites/:id`。
- 用户与设备：`GET /api/users`、`POST /api/devices`、`GET /api/devices`、`POST /api/devices/keys/claim`（设备头）、`POST /api/devices/:id/one-time-keys`、`DELETE /api/devices/:id`。
- 1:1 消息：`GET /api/conversations`、`GET /api/conversations/:peerId/messages`（设备头）、`POST /api/messages`（设备头）、`POST /api/messages/:id/reveal`（设备头，收件设备）、`POST /api/messages/:id/destroy`（设备头，收件设备）、`DELETE /api/messages/:id`（发送者）。
- 附件：`POST /api/attachments`（设备头，`application/octet-stream`）、`GET /api/attachments/:id`。
- 健康检查：`GET /healthz`（无需鉴权，`200 {status:'ok'}`）。

### 3.7 WebSocket 事件概览

- 路径 `/ws`，使用会话 Cookie（`sepril_session`）鉴权，失败拒绝握手（401）；帧格式 `{"type":"<事件名>","data":{...}}`；心跳 ping/pong 保活。
- **群聊事件（CONTRACT 9.4 新增）**：
  - `group.updated`：群名、成员增删或 owner 转移后广播给群成员（owner 退群后已不再属于该群，按服务端成员广播实现通知受影响用户刷新群列表）。
  - `group.deleted`：群因成员全部离开被删除时广播。
  - `group.message.new`：新群消息元数据通知（不含密文）。
  - `group.message.revealed`：群阅后即焚消息首次被查看（携带消息标识与 `revealedAt` 等状态信息）。
  - `group.message.destroyed`：群阅后即焚消息被销毁。
  - `group.message.recalled`：群消息被撤回。
  - `group.message.expired`：群消息过期或被兜底清理。
  - `group.session_key`：有新的群会话密钥信封送达（发给目标设备所属用户的在线连接，**不含密文**，客户端收到后调 `GET /api/groups/:id/session-keys` 拉取并解密）。
- **既有事件**：`message.new`、`message.revealed`、`message.destroyed`、`message.recalled`、`message.expired`、`device.key_changed`（`reason: 'device_added' | 'device_removed'`）、`presence`（`{userId, online}`），以及 `typing` 转发（客户端发 `{"type":"typing","data":{"toUserId":"..."}}`，服务端转发给对端在线连接；CONTRACT 第 6 节仅定义了 1:1 `toUserId` 形式的 typing，未定义群 typing 帧，前端不应对群聊发送未定义的 typing 负载）。

## 4. 数据表说明（SQLite）

数据库文件为 `$SEPRIL_DATA_DIR/sepril.db`，启用 WAL 与外键约束。基础 10 张表见 CONTRACT 第 8 节；群聊新增 5 张表及精确列名见 CONTRACT 第 9.5 节（合计 15 张主表）。

**基础表（CONTRACT 第 8 节）**

| 表 | 用途 |
|---|---|
| `meta` | 服务端内部状态标记（如管理员 bootstrap 初始化状态） |
| `users` | 账号：用户名、平台角色（`admin`/`user`）、Argon2id 密码哈希等 |
| `sessions` | 登录会话：会话令牌的 SHA-256 摘要、所属用户、过期时间（有效期由 `SEPRIL_SESSION_DAYS`，默认 30 天） |
| `invites` | 邀请码：邀请码、有效期、创建时间、使用时间与使用者、吊销状态 |
| `devices` | 设备：归属用户、设备名、identity key、创建/最近活跃时间 |
| `one_time_keys` | 设备的 one-time keys 池及领取状态 |
| `messages` | 1:1 消息元数据：收发双方与发送设备、`burn` 与 `retention` 策略、`created_at`/`expires_at`、状态（`active`/`viewed`/`destroyed`/`recalled`）、`revealed_at`/`recalled_at`/`destroyed_at` |
| `message_envelopes` | 1:1 按收件设备保存的 Olm 密文信封（`olm_type`、`ciphertext`） |
| `attachments` | 附件密文记录：密文大小、归属用户、存储引用、关联消息（`message_id`）、创建时间（用于鉴权与孤儿清理） |
| `message_attachments` | 1:1 消息与附件的绑定关系，用于归属鉴权与级联删除 |

**群聊新增表（CONTRACT 第 9.5 节，字段名为契约定义）**

| 表 | 列（括号内为契约列名） | 说明 |
|---|---|---|
| `groups` | `id, name, owner_id, created_at, updated_at` | 群基本信息与当前群主 ID；群名与 `owner_id` 对服务端可见 |
| `group_members` | `group_id, user_id, role, joined_at`（主键 `(group_id, user_id)`） | 群成员关系与群内角色（v1 业务为 `owner` 或 `member`），`joined_at` 用于决定 owner 退群时的最早加入者 |
| `group_session_keys` | `id, group_id, session_id, sender_device_id, recipient_device_id, olm_type, ciphertext, created_at` | 群会话密钥的 Olm 分发信封，按 `recipient_device_id` 定向存取；服务端只能看到元数据与 Olm 密文 |
| `group_messages` | `id, group_id, sender_id, sender_device_id, session_id, ciphertext, created_at, expires_at, retention_mode, retention_seconds, retention_at, burn_mode, burn_seconds, status, revealed_at, destroyed_at, recalled_at` | 每条群消息只存一份 Megolm 密文 `ciphertext`，与发送者、群、`session_id`、保留/阅后即焚策略、共享 `revealed_at` 与状态时间等元数据一起存储 |
| `group_message_attachments` | `group_message_id, attachment_id` | 群消息与附件的绑定关系，用于当前群成员下载鉴权与销毁/撤回/过期时的级联删除 |

补充说明：

- CONTRACT 9.4 文字中提到群消息附件复用 `POST /api/attachments`（`message_id` 改为可关联群消息，或在 `attachments` 表增加 `group_message_id`），而 9.5 明确给出了关联表 `group_message_attachments(group_message_id, attachment_id)`；具体采用关联表还是同时维护 `attachments` 上的可空列由阶段 1b 迁移脚本统一实现，对外 REST 行为不变。当前 `attachments` 已有 `message_id`（1:1）列，扩展时不得破坏 1:1 归属与孤儿清理语义。
- 数据库不保存消息明文、附件明文、附件密钥、群会话密钥明文、附件原始文件名或 MIME；群名、成员关系、`owner_id`、设备公钥、消息发送者/时间/策略状态与密文存储在数据库中。具体约束以迁移脚本与 `docs/CONTRACT.md` 一致性为准。

## 5. 部署与静态资源

- 单容器单进程：服务端进程同时提供 `/api/*`、`/ws`、`/healthz` 与 `apps/web/dist` 静态资源（`SEPRIL_WEB_DIR` 可覆盖，默认自动解析 `apps/web/dist`）；非 API 的 GET 请求走 SPA fallback 到 `index.html`（`Cache-Control: no-cache`）。
- 传输层：默认在进程内启用 HTTPS（`SEPRIL_TLS=on`），优先使用 `$SEPRIL_DATA_DIR/certs/fullchain.pem` 与 `privkey.pem`，否则自动生成并复用自签证书（SAN 含 `localhost`、`127.0.0.1`、`::1`、主机名），TLS 最低版本按契约目标 TLS 1.3 配置。`SEPRIL_TLS=off` 时仅监听 HTTP，供反向代理终止 TLS，并配合 `SEPRIL_TRUST_PROXY=1` 处理协议与客户端地址信息。Cookie 的 `Secure` 属性在所有模式下固定开启，因此反代必须提供 HTTPS 并转发 `X-Forwarded-Proto https`。
- 持久化：全部状态位于 `$SEPRIL_DATA_DIR`（默认 `/data`），包括 `sepril.db`、`blobs/`、`certs/`、`setup-token.txt`（初始化完成即删除）。CONTRACT 第 1 节与 PLAN 第 5 节均未定义额外的 `secret.key` 文件。
- 群人数上限：环境变量 `SEPRIL_MAX_GROUP_MEMBERS`（默认 50，见 CONTRACT 第 9.1 节），由服务端在建群与加人时校验；修改该值不会自动把已超限的旧群踢人，只限制后续加入操作（既有群是否可保持原人数属于边界情况，以服务端实现校验逻辑为准）。
- 安全响应头：服务端对响应附加与 [docs/CONTRACT.md](CONTRACT.md) 第 7 节一致的 CSP、`X-Content-Type-Options`、`X-Frame-Options`、`Referrer-Policy`、`Permissions-Policy`，TLS 开启时附加 `Strict-Transport-Security`。
- 容器镜像：多阶段构建，目标支持 `linux/amd64` 与 `linux/arm64`，规划发布到 `ghcr.io/hyrchen/sepril`（`latest`、`sha-<短sha>` 与版本标签）。

## 6. 技术选型理由

- **Megolm（群聊）+ Olm（密钥分发与 1:1）**：小规模私域群（默认上限 50 人）若对每条消息为所有成员的所有设备分别做 Olm 加密，上行载荷、存储与设备在线状态耦合成本随设备数线性放大。Megolm 让每位发送设备维护一个出站群会话（`OutboundGroupSession`），每条群消息只产生一份密文（`ciphertext`），服务端只存一份密文，天然适合多设备异步群聊；群会话密钥再利用已有的 Olm 1:1 安全信道（X3DH + Double Ratchet）按设备定向分发，避免设计自定义密钥分发协议。成员变更时轮换出站会话可控制密钥暴露面：新成员拿不到旧会话密钥，被移除成员拿不到新会话密钥。代价是 Megolm 的对称 ratchet 在两次会话轮换之间不提供后向（妥协后恢复）保密，且入站会话状态需要客户端自行持久化——这两点通过成员变更轮换与 IndexedDB 状态持久化缓解，并在安全文档中如实说明。Olm 同库提供 SAS 安全码生成能力，用于人工核验设备身份。
- **XChaCha20-Poly1305 分块加密**：对每个 1 MiB 分块使用独立 nonce 与认证标签，适合大文件流式处理，内存占用可控、可边下边校验；192 位 nonce 降低随机 nonce 冲突风险；AAD 绑定 `attachmentId + chunkIndex + totalChunks` 防止块重排、截断与跨附件替换。消息加密密钥与附件加密密钥相互独立。
- **Argon2id 与 hash-wasm**：密码哈希采用 Argon2id（OWASP 推荐基线至少 `memorySize=19456KiB, iterations=2, parallelism=1`），以 WASM 实现避免原生编译链，便于 amd64/arm64 多阶段镜像与跨平台开发。
- **better-sqlite3 + WAL**：同步 API、单文件、零运维，契合单进程单容器与中小规模私域部署；事务语义便于实现邀请码原子消费、成员上限内添加、附件绑定与级联删除。
- **Fastify + ws + React/Vite**：单进程承载 REST、WebSocket 与静态 SPA；前端纯静态资源、无外部 CDN/字体/遥测，满足严格 CSP 与隐私默认要求。
- **zod 共享 schema**：前后端复用请求校验与策略常量（阅后即焚预设 3/5/10/30/60 秒与自定义 1–86400 秒、保留策略预设 60 秒至 30 天与 10 年上限等），减少契约漂移。
