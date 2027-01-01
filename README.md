<div align="center">
  <h1>Sepril</h1>
  <p>让小团队在自己的服务器上开展端到端加密群聊和私聊</p>
</div>

<p align="center">
  <img src="https://img.shields.io/badge/React-19-087EA4?style=flat-square&amp;logo=react&amp;logoColor=white" alt="React 19" />
  <img src="https://img.shields.io/badge/Tailwind_CSS-4-06B6D4?style=flat-square&amp;logo=tailwindcss&amp;logoColor=white" alt="Tailwind CSS 4" />
  <img src="https://img.shields.io/badge/TypeScript-5-3178C6?style=flat-square&amp;logo=typescript&amp;logoColor=white" alt="TypeScript 5" />
  <img src="https://img.shields.io/badge/Node.js-22+-339933?style=flat-square&amp;logo=nodedotjs&amp;logoColor=white" alt="Node.js 22+" />
  <img src="https://img.shields.io/badge/Fastify-5-000000?style=flat-square&amp;logo=fastify&amp;logoColor=white" alt="Fastify 5" />
  <img src="https://img.shields.io/badge/SQLite-3-003B57?style=flat-square&amp;logo=sqlite&amp;logoColor=white" alt="SQLite 3" />
</p>

<p align="center">
  <a href="https://github.com/hyrchen/Sepril/releases"><img src="https://img.shields.io/github/v/release/hyrchen/Sepril?label=Release&amp;color=3b82f6" alt="Release" /></a>
  <a href="https://github.com/hyrchen/Sepril/blob/main/LICENSE"><img src="https://img.shields.io/github/license/hyrchen/Sepril?color=10b981" alt="License" /></a>
  <a href="https://github.com/hyrchen/Sepril/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/hyrchen/Sepril/ci.yml?branch=main&amp;label=CI" alt="CI" /></a>
</p>

---

## ✨ 为什么做这个聊天工具

小团队既需要一个固定的讨论空间，也希望自己决定谁能加入、数据存在哪里、消息保留多久。Sepril 把服务部署在自己的主机上，成员用浏览器就能参与讨论。

- 在团队服务器上建立项目群，邀请协作者加入，项目结束后移除成员。
- 在家庭 NAS 上分享照片和视频，为临时消息单独设置删除时间。

## 🚀 核心能力

- 注册管理：默认邀请制，可设置邀请码的使用次数与有效期，管理员也可以开启公开注册。
- 加密群聊：登录后默认进入群聊列表，每群默认最多 50 人，使用 Megolm 端到端加密。
- 1:1 私聊：通过 Olm 为收件人的每台活跃设备分别加密消息。
- 阅后即焚：支持查看一次（`view_once`）和秒级倒计时，群内按账号独立计时。
- 定时自动删除：按全局、会话或单条消息设置保留期限。
- 消息撤回：发送者可以撤回自己发出的群聊和私聊消息。
- 加密图片与视频：使用 XChaCha20-Poly1305 分块加密附件，图片缩略图单独加密。
- 服务端零明文：浏览器在上传前加密正文和附件，服务端不保存聊天内容明文。
- 设备管理：查看或移除设备，手动核验安全码并接收密钥变更提醒。
- 移动端与桌面端：手机使用单栏切换，电脑使用双栏布局，均可收发消息和管理群聊。
- 单容器部署：一条 Docker 命令即可启动网页、聊天服务和数据库。

## ⚡ 快速开始

### 📋 前置要求

- 主机：可运行 Linux 容器的 amd64 或 arm64 主机。启动前请限制 TCP 8443 端口仅供反向代理访问，不要直接暴露到公网。
- HTTPS 反向代理：容器只提供 HTTP，必须由 Nginx、Caddy、1Panel 或群晖反向代理等提供 HTTPS 入口并终止 TLS。
- Docker：20 或更高版本，使用 Compose 时还需 Docker Compose v2。
- 浏览器：支持 WebAssembly、IndexedDB 和 WebSocket 的现代浏览器。

### 📦 安装与运行

#### 🐳 Docker 部署

```bash
docker run -d \
  --name sepril \
  --restart unless-stopped \
  -p 8443:8443 \
  -e SEPRIL_TRUST_PROXY="0" \
  -e SEPRIL_MAX_UPLOAD_MB="100" \
  -e SEPRIL_MAX_GROUP_MEMBERS="50" \
  -e SEPRIL_SESSION_DAYS="30" \
  -v sepril-data:/data \
  ghcr.io/hyrchen/sepril:latest
```

也可以使用 Docker Compose：根目录已提供 `compose.yaml`，执行以下命令即可启动：

```bash
docker compose up -d
```

使用 Compose 时，先下载仓库根目录的 [compose.yaml](./compose.yaml)，在文件所在目录执行启动命令。两种方式都可以按需调整[环境变量](#-环境变量)。如果尚未发布 `latest`，请先将命令或 `compose.yaml` 中的镜像标签换为 `2.0.0`。

修改对外端口时只调整 `8443:8443` 左侧的端口，并同步更新反向代理的目标端口。数据库和附件保存在挂载到 `/data` 的 `sepril-data` 卷中，重建容器时请保留该卷。

按下方“反向代理”示例配置 HTTPS 入口，转发 `/ws` 的 WebSocket 升级请求，设置 `X-Forwarded-Proto: https`，并确保代理的请求体上限不低于 `SEPRIL_MAX_UPLOAD_MB`（默认 100 MB）。

首次启动后执行 `docker logs sepril`，找到 `Setup token:` 后的一次性凭证。在浏览器中打开反向代理的 HTTPS 地址，使用该凭证初始化管理员。登录 Cookie 始终带有 `Secure` 属性，直接访问 `http://IP:8443` 无法保持登录。

## 📖 使用说明

### 📋 环境变量

| 变量 | 必填 | 默认值 | 说明 |
| --- | --- | --- | --- |
| `SEPRIL_TRUST_PROXY` | 否 | `0` | 仅在可信代理后设为 `1` 或 `true`，详见下方反向代理说明。 |
| `SEPRIL_MAX_UPLOAD_MB` | 否 | `100` | 单个密文附件的大小上限，单位为 MB。 |
| `SEPRIL_MAX_GROUP_MEMBERS` | 否 | `50` | 每群人数上限，含群主，须为正整数。 |
| `SEPRIL_SESSION_DAYS` | 否 | `30` | 登录会话有效期，单位为天。 |
| `SEPRIL_BURN_GRACE_SECONDS` | 否 | `30` | 秒级阅后即焚的清理宽限，单位为秒。 |
| `SEPRIL_EXPIRY_SWEEP_MS` | 否 | `20000` | 过期数据清扫间隔，单位为毫秒。 |
| `SEPRIL_HOST` | 否 | `0.0.0.0` | 容器内监听地址。 |
| `SEPRIL_PORT` | 否 | `8443` | 容器内服务端口，修改后需同步调整端口映射右侧。 |
| `SEPRIL_DATA_DIR` | 否 | `/data` | 持久化目录，须与数据卷挂载路径一致。 |
| `SEPRIL_WEB_DIR` | 否 | `apps/web/dist` | 静态资源目录，设为 `off` 或 `none` 可关闭静态托管。 |

### 🔑 初始化、登录与邀请注册

没有管理员时，打开首页会自动进入初始化页面。填写系统标题、容器日志中的 Setup token、管理员用户名和密码。初始化成功后凭证失效，服务端删除 `/data/setup-token.txt`。请限制容器日志的访问权限。

已有账号可直接登录。管理员在设置中选择邀请有效期和可用次数，创建后可复制注册链接或邀请码，也可吊销尚有余量的邀请。旧邀请码沿用一次限制。公开注册默认关闭；管理员开启后，任何能访问站点的人都能不填邀请码注册普通账号。关闭后恢复邀请制，不影响已有账号。

管理员进入“设置”后默认打开“管理概览”，可查看成员、群聊、消息、设备、有效邀请和存储占用，以及 `sepril.db`、WAL、共享内存等服务器数据文件信息；“服务器文件”页列出加密附件的文件元数据（上传者、大小、创建时间、关联群聊/私聊、缺失或未登记状态），不提供内容下载。

将注册链接或邀请码私下交给受邀人。对方打开链接或登录页选择“邀请注册”，填写邀请码、用户名和密码即可加入。

### 👥 创建群聊与管理成员

在会话列表选择“创建群聊”，填写群名并选择已注册用户。创建者成为群主，默认人数上限包含群主。

群主打开右上角“群聊操作”可修改群名或添加成员，在“查看成员”中可移除其他成员。成员可选择“退出群聊”。群主退出时，群主身份自动转给最早加入的剩余成员；最后一人退出时删除群聊。

### 💬 私聊、收发消息与撤回

选择“发起私聊”并选中一名用户，即可进入 1:1 会话。群聊与私聊的操作相同：

- 文字：在底部输入后点发送。桌面端按 Enter 发送，按 Shift+Enter 换行。
- 图片与视频：用附件按钮选择文件，桌面端也可拖入文件。接收端在本机解密，点图片可放大查看，视频可在会话内播放。
- 撤回：长按或右键点击自己发出的消息，选择撤回并确认。群主不能代替其他成员撤回消息。

### 🔥 阅后即焚

在发送选项中为下一条消息选择“查看一次”或倒计时。预设为 3、5、10、30、60 秒，也可自定义 1–86400 秒。发出后该选项复位。

正文默认隐藏。点击查看后，客户端先获取密文，文本解密成功、图片加载成功或视频首帧就绪后，才向服务端确认查看。下载、解密失败不启动新的倒计时。群内按账号分别计时，同一账号多台设备共用首次确认的期限。消息的全局保留期限仍然有效。

- 查看一次（`view_once`）：关闭已展示的内容时请求销毁。群里一人关闭不影响其他账号。若销毁请求未送达，服务端在该账号首次确认查看 1800 秒后兜底清理。
- 秒级倒计时（`seconds`）：倒计时结束后关闭显示并请求销毁，提前关闭不会重置计时。

### ⏳ 定时自动删除

保留策略按单条消息、会话默认、全局默认的顺序取值。单条期限不能超过当前生效的默认期限。全局和会话偏好仅保存在本机，修改只影响之后发送的消息。

- 全局：在“设置 → 默认消息保留时间”选择永久保留或预设时长（1 分钟、5 分钟、30 分钟、1 小时、24 小时、7 天、30 天）。
- 会话：在聊天页发送选项中修改“会话默认保留”，可跟随全局、选择预设、自定义秒数或指定未来的日期时间。
- 单条：在同一面板修改“下一条保留”，可自定义时长或指定时间，发送后恢复为跟随会话默认。

### 🔎 设备管理与安全码核验

在“设置”中查看本机及其他设备，移除不再使用的设备。移除远端设备不会擦除其已经保存的内容。收到设备密钥变化提醒后，请重新核验。

1. 双方从群成员列表选择对方，或在私聊中打开“核验设备安全码”，各自选中对方正在使用的设备。
2. 保持窗口打开，当面或通过可信的独立渠道交换临时公钥。
3. 粘贴对方的临时公钥，选择“生成安全码”，逐组核对双方显示的六组数字。
4. 全部一致才算通过。如有差异，先暂停发送敏感信息，确认设备身份后再试。手机和电脑需分别核验。

### 🚪 退出登录与清除本机数据

在“设置”中选择“退出登录”并确认。本机密钥、会话状态、消息副本和保留偏好会被清除，重新登录无法恢复本机历史。其他设备的数据不会随之清除。

## 🧠 功能细节

### 🔒 数据流与零明文边界

浏览器先加密再上传。服务端通过 WebSocket 通知设备，设备再按权限获取密文并在本地解密。聊天数据以私聊密文信封、群密钥信封、群消息密文、密文附件 blob 和必要元数据的形式保存。SQLite 使用 WAL 模式，数据库位于 `/data/sepril.db`，附件位于 `/data/blobs/`。

零明文指消息正文和附件内容，不代表匿名。服务端仍可见账号、设备公钥、群名、成员关系、发送者、时间、密文大小及保留策略。

### 🗝️ 群聊与私聊加密

每台发送设备为每个群维护独立的 Megolm 出站会话，每条群消息只加密一次。客户端通过 Olm 向当前成员的各台设备分发群会话密钥。发送前发现成员或设备变动、该会话已发送 100 条消息或已创建满 7 天，客户端就会轮换密钥。

新成员不会收到加入前的密钥，无法解密此前的历史。被移除的成员失去对群消息、密钥和附件的服务端访问权，但已取得的内容不会被远程擦除。单份群密文降低了分发开销，代价是群会话密钥泄露可能影响该会话内多条消息，直到轮换。

1:1 私聊通过 Olm 的 X3DH 建立会话，使用 Double Ratchet 更新密钥。发送端为收件人的每台活跃设备生成独立信封。

### 🖼️ 附件处理

浏览器用 Canvas 重编码并压缩图片，去除原 EXIF，生成最长边不超过 1280 像素的主图和 320 像素的缩略图，分别加密。视频直接加密原文件，可能保留拍摄元数据。

附件按块使用 XChaCha20-Poly1305 认证加密。附加认证数据（AAD）绑定发送端预先生成的 `aadId`、块序号和总块数，而非上传后才分配的服务端附件 ID。解密密钥与 `aadId` 随加密消息传递。

### 🧹 销毁与过期清扫

阅后即焚消息在查看前只返回元数据。首次查看后，服务端记录查看时间。秒级模式在倒计时结束后另留默认 30 秒宽限，供客户端提交销毁请求；宽限不是额外展示时间。超过宽限或查看一次的兜底期限后，服务端强制清理。未查看的消息仍受定时删除策略约束。

服务端在读取时检查过期状态，默认每 20 秒清扫一次。撤回、销毁或过期后，原位置只显示时间和状态，不显示正文。群消息按账号销毁后，其他仍有权查看的成员还能读取内容；全部失效、全局过期或发送者撤回后清理密文和附件。旧版本已经彻底删除的记录不能恢复。查看确认由客户端发起，不能防止修改过的客户端保留内容，也不能擦除离线副本、截图或备份。

### 🛡️ 安全边界与已知限制

- 传输安全：反向代理为浏览器连接提供 TLS，代理到服务端的 HTTP 流量应留在本机或可信网络内。消息和附件的端到端加密仍由浏览器完成。
- 纯 Web 客户端无法防止恶意服务器篡改下发的 JavaScript，也无法保护已失陷的终端或阻止对方截屏、复制和另存。
- 设备密钥和本地历史依赖浏览器的 IndexedDB，不支持跨设备历史同步。备份服务端数据不能恢复本机私钥。
- SAS 安全码需手动交换临时公钥，不支持自动实时交换。网页没有 Service Worker，不提供离线缓存。
- 依赖审计仍有提示，部署前应检查锁文件、依赖更新及镜像来源。

### 🔀 反向代理

以下示例假设 Nginx 运行在 Docker 宿主机上。将这段配置放入已配置 HTTPS 证书的 `server` 块中，`location /` 同时处理网页、API 和 `/ws`：

```nginx
location / {
    proxy_pass http://127.0.0.1:8443;
    proxy_http_version 1.1;
    proxy_set_header Host $http_host;
    proxy_set_header X-Real-IP $remote_addr;
    proxy_set_header X-Forwarded-For $remote_addr;
    proxy_set_header X-Forwarded-Proto https;
    proxy_set_header Upgrade $http_upgrade;
    proxy_set_header Connection "upgrade";
    client_max_body_size 100m;
    proxy_read_timeout 1h;
    proxy_send_timeout 1h;
    proxy_buffering off;
}
```

仅当容器端口只允许可信代理访问，且代理会覆盖客户端传入的转发头时，才可按需设置 `SEPRIL_TRUST_PROXY=1`，让服务端识别原始客户端 IP 和请求协议。

### 🐳 证书、备份与升级

TLS 证书及私钥由反向代理管理和续期，无需挂载到 Sepril 容器。

备份前先停容器，再完整备份 `/data`，包括数据库、仍存在的 WAL 文件及附件。请限制备份的访问权限。升级时先备份，再替换镜像并重建容器，保留原 `sepril-data` 卷。

默认使用 `latest`。如需固定版本，可将镜像标签换为已发布的完整版本号，例如 `ghcr.io/hyrchen/sepril:2.0.0`。容器以 `node` 用户运行，复用已有数据目录时请确保该用户有读写权限。

## 🧱 技术栈

- TypeScript：编写前后端代码和共享类型。
- Node.js：运行服务端及构建工具。
- Fastify：处理 HTTP API 与静态资源请求。
- SQLite（better-sqlite3）：存储账号、群组、密文和元数据。
- ws：通过 WebSocket 推送消息及设备事件。
- hash-wasm：使用 Argon2id 哈希密码。
- React：构建聊天和设备管理界面。
- Vite：提供前端开发服务器并打包网页。
- Tailwind CSS：实现响应式布局与主题样式。
- shadcn/ui：基于 Radix 原语实现本地界面组件。
- lucide-react：提供界面图标。
- @matrix-org/olm：通过 WebAssembly 运行 Olm 和 Megolm。
- libsodium-wrappers-sumo：使用 XChaCha20-Poly1305 加密附件。
- idb：管理浏览器 IndexedDB 中的设备状态和本地消息。
- zod：校验请求和消息载荷。
- Vitest：运行单元测试。
- Docker：构建和运行单容器镜像。
- GitHub Actions：执行持续集成与发布任务。

## 🗂️ 项目结构

```text
Sepril/
├── .github/           # Issue 模板与 GitHub Actions 工作流
├── apps/
│   ├── server/        # API、WebSocket、SQLite 和附件存储
│   └── web/           # 浏览器界面、加密逻辑与本地存储
├── packages/shared/   # 共享类型、常量与校验规则
├── tests/             # Docker 工作流、容器冒烟、黑盒与浏览器端到端测试
├── .dockerignore      # 镜像构建排除规则
├── Dockerfile         # 多阶段构建与运行配置
├── compose.yaml       # 单服务部署配置
├── package.json       # npm 工作区与开发命令
├── README.md          # 部署和使用说明
├── SECURITY.md        # 安全问题报告流程
└── LICENSE            # GPL-3.0 许可证
```

## 👨‍💻 本地开发

### 🧰 环境

- Node.js：22 或更高版本，建议使用当前维护的 22.x 补丁版本。
- npm：使用支持 workspaces 的随 Node.js 提供的版本。

### 📦 安装与构建

```bash
npm ci
npm run build
```

服务端与网页产物分别位于 `apps/server/dist` 和 `apps/web/dist`。

### 🧪 测试与校验

```bash
npm run lint
npm run typecheck
npm run test
node tests/blackbox/run.mjs
```

### 🐳 本地构建镜像

本机运行时可访问 `http://127.0.0.1:8443` 自测。Docker 冒烟脚本默认通过该 HTTP 地址验证服务；浏览器登录测试请使用 HTTPS 反向代理。

```powershell
docker build -t sepril:local .
pwsh -File tests/docker-smoke.ps1 -Image sepril:local
```

## 🔐 安全报告

如果发现安全问题，请不要公开披露细节。请优先参考仓库中的 [SECURITY.md](./SECURITY.md) 提交安全报告。

## 📄 许可证

本项目基于 [GPL-3.0](./LICENSE) 开源。

<div align="center">
  <sub>Built with ❤️ by Sunny</sub>
</div>
