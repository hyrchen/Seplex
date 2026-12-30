# Sepril 协议契约（冻结版 v1，阶段 1 起生效）

> 主 agent 冻结的 REST / WebSocket / 配置契约。开发、测试、文档均以本文件为准；如需变更须由主 agent 修订本文件。实现细节见 `docs/PLAN.md`。

## 0. 通用约定

- REST 前缀 `/api`，JSON 请求与响应（附件上传/下载除外）。
- 错误统一返回 `{ "error": { "code": "<英文大写常量>", "message": "<中文说明>" } }`。
- 所有非 GET 请求必须携带请求头 `x-sepril-client: web`，否则 `403 CSRF_REJECTED`。
- 会话 Cookie：`sepril_session`，`HttpOnly; Secure; SameSite=Strict; Path=/`。
- 需要“设备上下文”的接口（`POST /api/messages`、`GET /api/conversations/:peerId/messages`、`POST /api/messages/:id/reveal`、`POST /api/messages/:id/destroy`、`POST /api/devices/keys/claim`、`POST /api/attachments`）必须携带 `x-sepril-device-id`，且该设备必须属于当前登录用户，否则 `403 DEVICE_MISMATCH`；`DELETE /api/messages/:id` 与 `GET /api/attachments/:id` 以发送者/参与者身份鉴权为主，不强制设备头。
- `Secure` Cookie 属性在所有模式下固定开启（`SEPRIL_TLS=off` 时须由外层 HTTPS 反向代理提供 TLS）。
- 常用错误码：`UNAUTHORIZED`(401)、`FORBIDDEN`(403)、`CSRF_REJECTED`(403)、`SETUP_TOKEN_INVALID`(403)、`NOT_FOUND`(404)、`VALIDATION_ERROR`(400)、`INVALID_CREDENTIALS`(401)、`INVITE_INVALID`(400)、`USERNAME_TAKEN`(409)、`SETUP_COMPLETED`(409)、`MESSAGE_GONE`(409)、`PAYLOAD_TOO_LARGE`(413)、`DEVICE_MISMATCH`(403)、`RATE_LIMITED`(429)、`INTERNAL_ERROR`(500)。
- 用户名：3–32 位 `[A-Za-z0-9_]`；密码：10–128 字符。

## 1. 配置（环境变量）

| 变量 | 默认 | 说明 |
|---|---|---|
| `SEPRIL_HOST` | `0.0.0.0` | 监听地址（测试用 `127.0.0.1`） |
| `SEPRIL_PORT` | `8443` | 监听端口 |
| `SEPRIL_DATA_DIR` | `/data` | 数据目录（`sepril.db`、`blobs/`、`certs/`、`setup-token.txt`） |
| `SEPRIL_TLS` | `on` | `off` 时仅 HTTP，供反向代理 |
| `SEPRIL_TRUST_PROXY` | 未设置 | 反代场景 |
| `SEPRIL_MAX_UPLOAD_MB` | `100` | 单附件密文上限 |
| `SEPRIL_BURN_GRACE_SECONDS` | `30` | 阅后即焚到期后的服务端宽限 |
| `SEPRIL_SESSION_DAYS` | `30` | 会话有效期 |
| `SEPRIL_EXPIRY_SWEEP_MS` | `20000` | 过期清扫间隔 |
| `SEPRIL_WEB_DIR` | 自动解析 `apps/web/dist` | 静态资源目录 |

TLS：优先 `$SEPRIL_DATA_DIR/certs/fullchain.pem` 与 `privkey.pem`；否则自动生成并在 `$SEPRIL_DATA_DIR/certs/` 复用自签证书（SAN 含 `localhost`、`127.0.0.1`、`::1`、主机名）。

## 2. 账号与认证

| 方法与路径 | 权限 | 请求 | 成功响应 | 说明 |
|---|---|---|---|---|
| `POST /api/setup/admin` | 无 | `{token, username, password}` | `201 {user:{id,username,role:'admin'}}` + Cookie | 已初始化 `409 SETUP_COMPLETED`；token 错 `403 SETUP_TOKEN_INVALID` |
| `POST /api/auth/login` | 无 | `{username, password}` | `200 {user}` + Cookie | 失败 `401 INVALID_CREDENTIALS` |
| `POST /api/auth/logout` | 登录 | — | `204` | 清 Cookie 并删除会话 |
| `GET /api/auth/me` | 登录 | — | `200 {user:{id,username,role}}` | 未登录 `401 UNAUTHORIZED` |
| `POST /api/invites` | 管理员 | `{expiresInSeconds?}` 默认 `604800`，上限 `2592000` | `201 {invite:{id,code,expiresAt,createdAt}}` | |
| `GET /api/invites` | 管理员 | — | `200 {invites:[{id,code,expiresAt,usedAt,usedBy,createdAt,revokedAt}]}` | |
| `DELETE /api/invites/:id` | 管理员 | — | `204` | 吊销未使用邀请 |
| `POST /api/auth/register` | 无 | `{inviteCode, username, password}` | `201 {user}` + Cookie | 邀请无效/过期/已用 `400 INVITE_INVALID`；重名 `409 USERNAME_TAKEN`；邀请原子单次消费 |

初始化凭证：无管理员时启动生成一次性 token，打印到 stdout `Setup token: <token>` 并写入 `$SEPRIL_DATA_DIR/setup-token.txt`；初始化成功后删除文件并清除状态，重启不再打印。

## 3. 用户与设备

| 方法与路径 | 权限 | 请求 | 成功响应 |
|---|---|---|---|
| `GET /api/users` | 登录 | — | `200 {users:[{id,username,role,devices:[{id,name,identityKey,createdAt,lastSeenAt}]}]}`（`lastSeenAt` 在该设备建立 WebSocket 连接及心跳时更新） |
| `POST /api/devices` | 登录 | `{name, identityKey(base64 32B), oneTimeKeys:[{keyId,key(base64 32B)}]}`（1–100） | `201 {device:{id,userId,name,identityKey,createdAt}}` |
| `GET /api/devices` | 登录 | — | `200 {devices:[...当前用户设备]}` |
| `POST /api/devices/keys/claim` | 登录 + `x-sepril-device-id` | `{userId, deviceIds:[...]}` | `200 {devices:[{id,userId,identityKey,oneTimeKey:{keyId,key}|null}]}`，每个设备原子领取一个未领取 OTPK |
| `POST /api/devices/:id/one-time-keys` | 登录（仅自己设备） | `{oneTimeKeys:[...]}` | `200 {count}`（未领取池上限 100） |
| `DELETE /api/devices/:id` | 登录（仅自己设备） | — | `204` |

设备注册与删除会向其他在线用户广播 `device.key_changed`（`reason: 'device_added' | 'device_removed'`）。

## 4. 消息与阅后即焚

### 4.1 `POST /api/messages`

权限：登录 + `x-sepril-device-id`（等于 `senderDeviceId`）。

```json
{
  "toUserId": "string",
  "senderDeviceId": "string",
  "burn": { "mode": "off | view_once | seconds", "seconds": 5 },
  "retention": { "mode": "forever | duration | at", "seconds": 3600, "at": "ISO 时间" },
  "envelopes": [{ "recipientDeviceId": "string", "olmType": 0, "ciphertext": "base64" }],
  "attachmentIds": ["attachmentId"]
}
```

- `burn.mode='seconds'` 时 `seconds` 范围 `1–86400`；`retention.mode='duration'` 时 `seconds` 为正数（上限 10 年）；`retention.mode='at'` 时必须为未来时间。
- `recipientDeviceId` 必须属于 `toUserId` 且不重复；`attachmentIds` 必须均为当前用户所有且尚未绑定其他消息。
- 服务端计算 `expiresAt`（`forever` → `null`）。消息内容类型/正文均在密文内，服务端不解析。
- 成功 `201 {message: 元数据}`，并向收件人所有在线连接广播 `message.new`（不含密文）。

### 4.2 查询

- `GET /api/conversations`（登录）→ `200 {conversations:[{peer:{id,username}, lastMessageAt}]}`，按最后消息时间倒序。
- `GET /api/conversations/:peerId/messages?before=<ISO>&limit=<1..100，默认 50>`（登录 + `x-sepril-device-id`）→ `200 {messages:[...按时间倒序...]}`。
- 每条消息字段：`id, direction('in'|'out'), senderId, senderDeviceId, recipientId, createdAt, expiresAt, retention, burn, status('active'|'viewed'|'destroyed'|'recalled'), revealedAt, recalledAt, destroyedAt, hasAttachments, envelope`。
- `retention` 单条合法性校验由服务端负责；“不超过全局/会话保留上限”由客户端在发送前执行（全局与会话设置为客户端本地偏好）。
- `envelope` 仅在非阅后即焚消息且请求设备为收件设备时返回 `{olmType,ciphertext}`；阅后即焚消息恒为 `null`；发送方向为 `null`。已过期消息不返回。

### 4.3 reveal / destroy / 撤回

| 方法与路径 | 权限 | 语义 |
|---|---|---|
| `POST /api/messages/:id/reveal` | 收件设备 | 仅 `burn.mode != 'off'`。首次调用写入 `revealedAt`；返回 `200 {envelope:{olmType,ciphertext}, revealedAt, burn, destroyAt}`（`seconds` 模式 `destroyAt = revealedAt + seconds`，`view_once` 为 `null`）。destroy 之前同一收件设备重复 reveal 幂等返回 200 且不覆盖 `revealedAt`。消息已 destroyed/recalled/过期 → `409 MESSAGE_GONE`。首次 reveal 向发送者广播 `message.revealed`。 |
| `POST /api/messages/:id/destroy` | 收件设备 | 仅阅后即焚消息。置 `destroyed`、删除信封与附件 blob，广播 `message.destroyed`，`204`（幂等）。 |
| `DELETE /api/messages/:id` | 发送者 | 撤回：置 `recalled`、删除信封与附件 blob，广播 `message.recalled`，`204`。 |

### 4.4 过期清扫

- 定时（`SEPRIL_EXPIRY_SWEEP_MS`）+ 读取惰性清理。
- 条件：`expiresAt <= now`，或 `burn.mode='seconds' && revealedAt + seconds + SEPRIL_BURN_GRACE_SECONDS <= now`，或 `burn.mode='view_once' && revealedAt + 1800s <= now`（已查看但客户端未 destroy 的兜底清理）。
- 动作：硬删除消息行、信封、附件 blob 与记录，广播 `message.expired`。
- 未被任何消息绑定的孤儿附件超过 24 小时一并清理。

## 5. 附件

| 方法与路径 | 权限 | 说明 |
|---|---|---|
| `POST /api/attachments` | 登录 + `x-sepril-device-id`，`Content-Type: application/octet-stream` | 流式写入密文字节；0 字节 `400`；超过 `SEPRIL_MAX_UPLOAD_MB` → `413 PAYLOAD_TOO_LARGE`；成功 `201 {id,size}` |
| `GET /api/attachments/:id` | 附件所有者或引用该附件的消息参与者 | 流式返回 `application/octet-stream`，`Cache-Control: no-store`；无权 `404` |

消息销毁、撤回或过期时级联删除 blob 与记录。

## 6. WebSocket

- 路径 `/ws`；Cookie 会话鉴权，失败拒绝握手（401）。
- 帧格式：`{"type":"<事件名>","data":{...}}`。
- 服务端事件：`message.new`、`message.revealed`、`message.destroyed`、`message.recalled`、`message.expired`、`device.key_changed`、`presence`，以及 `typing` 转发。
  - `presence`：`data: {userId, online: boolean}`，用户任一连接上线/全部连接下线时向其他在线用户广播。
  - `typing`（可选转发）：客户端发送 `{"type":"typing","data":{"toUserId":"..."}}`，服务端转发给对端在线连接。
- 心跳 ping/pong 保活。

## 7. 静态资源、健康检查与安全头

- `GET /healthz` → `200 {status:'ok'}`（无需鉴权）。
- `/api/*` 未知路径 → `404` JSON 错误。
- 其余 GET 由 `apps/web/dist`（`SEPRIL_WEB_DIR`）提供，SPA fallback 至 `index.html`；`index.html` `Cache-Control: no-cache`。
- 安全响应头：`Content-Security-Policy: default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'`、`X-Content-Type-Options: nosniff`、`X-Frame-Options: DENY`、`Referrer-Policy: no-referrer`、`Permissions-Policy: camera=(), microphone=(), geolocation=()`，TLS 开启时 `Strict-Transport-Security`。
- 日志仅记录 method、path（去 query）、statusCode、耗时、错误类别；不得记录 body、cookie、密文、密码、token 明文。

## 8. 数据表（SQLite，WAL，`$SEPRIL_DATA_DIR/sepril.db`）

`meta`、`users`、`sessions`、`invites`、`devices`、`one_time_keys`、`messages`、`message_envelopes`、`attachments`、`message_attachments`。字段语义见 `docs/PLAN.md` 与本契约。

## 9. 群聊契约（v1.1 追加，群聊为首要场景）

群聊采用 **Megolm**（`@matrix-org/olm` 的 OutboundGroupSession / InboundGroupSession）：每位发送设备为每个群维护一个出站群会话，群消息用当前出站会话加密为单份密文；群会话密钥（session key）由发送设备通过已有 Olm 1:1 会话分别加密分发给群内其他成员的每个设备（服务端只存 Olm 信封密文）。成员变更后客户端轮换出站会话并重新分发新会话密钥。

### 9.1 群组与成员

- 群组上限：`SEPRIL_MAX_GROUP_MEMBERS`（默认 50，环境变量）。
- 角色：`owner`（创建者/群主，可转让或离开时自动转移）、`admin`、`member`（v1 仅区分 owner 与普通成员，owner 拥有管理权）。

| 方法与路径 | 权限 | 请求 | 成功响应 |
|---|---|---|---|
| `POST /api/groups` | 登录 | `{name(1–64 字符), memberIds?: string[]}` | `201 {group}`；创建者为 owner 并自动加入；`memberIds` 必须为已存在用户且去重；人数超限 `400 GROUP_LIMIT_EXCEEDED` |
| `GET /api/groups` | 登录 | — | `200 {groups:[{id,name,ownerId,createdAt,memberCount,lastMessageAt}]}`（仅自己所在群，按 lastMessageAt 倒序） |
| `GET /api/groups/:id` | 群成员 | — | `200 {group:{id,name,ownerId,createdAt,members:[{userId,username,role,joinedAt,devices:[{id,name,identityKey,createdAt}]}]}}`；非成员 `404` |
| `PATCH /api/groups/:id` | owner | `{name}` | `200 {group}`；广播 `group.updated` 给群成员 |
| `POST /api/groups/:id/members` | owner | `{userIds:[...]}` | `200 {group}`；超出上限 `400 GROUP_LIMIT_EXCEEDED`；广播 `group.updated` |
| `DELETE /api/groups/:id/members/:userId` | owner 或本人（退群） | — | `200 {group}` 或群已空被删除时 `204`；owner 退群时自动把 owner 转给最早加入的剩余成员；`group.updated` / `group.deleted` 广播 |

- 群组元数据（群名、成员关系、创建时间）对服务端可见；消息内容、附件内容、群会话密钥对服务端不可见。
- 新成员加入后只能解密加入之后产生的新会话密钥所加密的消息（前向保护；加入前的历史密文不可解密，除非客户端显式重新分发，v1 不做历史共享）。
- 成员被移除或主动退群后：服务端立即拒绝其读取群消息/附件/会话密钥，客户端（任一在线成员设备）应轮换新的群会话并分发；v1 不重写历史，旧消息对仍持有旧会话密钥的设备可解。

### 9.2 群会话密钥分发

| 方法与路径 | 权限 | 请求 | 成功响应 |
|---|---|---|---|
| `POST /api/groups/:id/session-keys` | 群成员 + `x-sepril-device-id`（等于 `senderDeviceId`） | `{senderDeviceId, sessionId(base64/字符串), envelopes:[{recipientDeviceId, olmType:0|1, ciphertext(base64)}]}` | `201 {stored: n}`；`recipientDeviceId` 必须为当前群成员的其他设备（不得包含发送设备自身）；否则 `400`/`403`；向目标设备所属用户广播 `group.session_key`（不含密文） |
| `GET /api/groups/:id/session-keys` | 群成员 + `x-sepril-device-id` | — | `200 {sessionKeys:[{id, sessionId, senderDeviceId, olmType, ciphertext, createdAt}]}`，仅返回发给请求设备的信封；非成员 `404`；已移除成员不再返回新密钥 |

### 9.3 群消息

| 方法与路径 | 权限 | 请求 / 语义 |
|---|---|---|
| `POST /api/groups/:id/messages` | 群成员 + `x-sepril-device-id` | body `{senderDeviceId, sessionId, ciphertext(base64), burn, retention, attachmentIds?}`（策略与 1:1 相同：`burn.mode: off|view_once|seconds`，`retention.mode: forever|duration|at`）；服务端校验成员身份与单条策略合法性，计算 `expiresAt`；`201 {message}`；向当前群成员广播 `group.message.new`（仅元数据，不含密文） |
| `GET /api/groups/:id/messages?before=&limit=` | 群成员 + `x-sepril-device-id` | `200 {messages:[...按时间倒序...]}`；字段：`id, groupId, senderId, senderDeviceId, sessionId, createdAt, expiresAt, retention, burn, status, revealedAt, recalledAt, destroyedAt, hasAttachments, ciphertext`（阅后即焚消息 `ciphertext` 恒为 `null`；非成员 `404`；已过期消息不返回） |
| `POST /api/groups/:id/messages/:messageId/reveal` | 群成员 + `x-sepril-device-id` | 仅阅后即焚消息；首次调用写入 `revealedAt`（群内全局共享），重复 reveal 幂等；`200 {ciphertext, sessionId, revealedAt, burn, destroyAt}`；已 destroyed/recalled/过期 → `409 MESSAGE_GONE`；首次 reveal 广播 `group.message.revealed` |
| `POST /api/groups/:id/messages/:messageId/destroy` | 群成员 + `x-sepril-device-id` | 销毁阅后即焚消息：置 `destroyed`、删除密文与附件 blob，广播 `group.message.destroyed`，`204`（幂等） |
| `DELETE /api/groups/:id/messages/:messageId` | 发送者 | 撤回：置 `recalled`、删除密文与附件 blob，广播 `group.message.recalled`，`204` |

群聊阅后即焚语义：群内**共享**计时——首位查看者 reveal 时写入 `revealedAt`，`seconds` 模式在 `revealedAt + seconds + 宽限` 后由服务端强制删除，`view_once` 在任一成员 destroy 或 `revealedAt + 1800s` 兜底删除；销毁后所有成员均无法再查看（已截图/另存不在保护范围）。

### 9.4 群聊附件、清扫与 WebSocket 事件

- 群消息附件复用 `POST /api/attachments`（`message_id` 改为可关联群消息，或在 `attachments` 表增加 `group_message_id`）；`GET /api/attachments/:id` 允许发送者与当前群成员读取；群消息销毁/撤回/过期时级联删除 blob 与记录。
- 过期清扫同样适用于群消息：`expiresAt <= now`、`seconds` 宽限到期、`view_once` 1800s 兜底 → 硬删除密文/附件并广播 `group.message.expired`。
- 新增 WebSocket 事件：`group.updated`、`group.deleted`、`group.message.new`、`group.message.revealed`、`group.message.destroyed`、`group.message.recalled`、`group.message.expired`、`group.session_key`。
- 所有群接口的非 GET 请求同样必须带 `x-sepril-client: web`；成员校验失败返回 `404 NOT_FOUND`（不泄露群是否存在）。

### 9.5 新增数据表

`groups(id,name,owner_id,created_at,updated_at)`、`group_members(group_id,user_id,role,joined_at,PRIMARY KEY(group_id,user_id))`、`group_session_keys(id,group_id,session_id,sender_device_id,recipient_device_id,olm_type,ciphertext,created_at)`、`group_messages(id,group_id,sender_id,sender_device_id,session_id,ciphertext,created_at,expires_at,retention_mode,retention_seconds,retention_at,burn_mode,burn_seconds,status,revealed_at,destroyed_at,recalled_at)`、`group_message_attachments(group_message_id,attachment_id)`。
