<div align="center">
  <img src="./apps/web/public/icon-512.png" alt="Seplex Logo" width="120" />
  <h1>Seplex</h1>
  <p>端到端加密、服务端零明文的轻量自托管即时通讯平台</p>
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
  <a href="https://github.com/hyrchen/Seplex/releases"><img src="https://img.shields.io/github/v/release/hyrchen/Seplex?label=Release&amp;color=3b82f6" alt="Release" /></a>
  <a href="https://github.com/hyrchen/Seplex/blob/main/LICENSE"><img src="https://img.shields.io/github/license/hyrchen/Seplex?color=10b981" alt="License" /></a>
  <a href="https://github.com/hyrchen/Seplex/actions/workflows/ci.yml"><img src="https://img.shields.io/github/actions/workflow/status/hyrchen/Seplex/ci.yml?branch=main&amp;label=CI" alt="CI" /></a>
</p>

---

## ✨ 为什么做这个聊天工具

主流即时通讯软件通常由第三方集中托管明文消息，而常见开源自托管聊天方案往往依赖数据库、缓存、联邦网关等多套组件，维护门槛较高。Seplex 面向希望完全掌控数据、又不想维护重型架构的个人与小团队，将端到端加密、阅后即焚、定时清理与后台管控整合进单个轻量容器和 SQLite 文件中，开箱即可部署。

- 亲友、小团队或独立工作区搭建私密聊天空间，服务端不留存聊天内容明文
- 临时传递凭证、截图或敏感讨论，需要查看一次即焚或按时段自动清理消息
- 在低配 VPS、家用 NAS 或内网服务器上用单行 Docker 命令快速自托管并按需管理成员权限

## 🚀 核心能力

- 端到端加密：私聊基于 Olm、群聊基于 Megolm 在浏览器端完成加解密，服务端不保存消息正文与附件明文。
- 加密图片与视频：支持图文和视频混发，附件按块通过 XChaCha20-Poly1305 加密，图片自动去除 EXIF 并独立加密缩略图。
- 即时消息互动：支持 Markdown 排版、引用回复、消息编辑与撤回、表情回应、已读回执以及在线与输入状态提示。
- 阅后即焚：支持查看一次和秒级倒计时，阅读结束或超时后由客户端与服务端协同清理内容。
- 定时自动删除：支持按全局、会话或单条消息设置保留期限，并可为群聊配置按天自动清空历史消息。
- 设备与密钥核验：支持多设备独立加密与远程移除，可通过六组安全码核验对方设备并在密钥变更时及时提醒。
- 成员与权限管理：支持邀请码与公开注册切换，管理员可管理成员、群聊、存储文件并控制普通成员的私聊与建群权限。
- 轻量单容器部署：单 Docker 镜像集成前后端与 SQLite 存储，零环境变量启动，参数均在系统后台即时调整。

## ⚡ 快速开始

### 📋 前置要求

- 主机：可运行 Linux 容器的 amd64 或 arm64 主机。
- Docker：20 或更高版本，使用 Compose 时还需 Docker Compose v2。
- 浏览器：支持 WebAssembly、IndexedDB 和 WebSocket 的现代浏览器。

### 📦 安装与运行

#### 🐳 Docker 部署

```bash
docker run -d --name seplex --restart unless-stopped -p 8443:8443 -v seplex-data:/data ghcr.io/hyrchen/seplex:latest
```

也可以使用 Docker Compose：根目录已提供 `compose.yaml`，执行以下命令即可启动：

```bash
docker compose up -d
```

容器内固定监听 `0.0.0.0:8443` 并将数据保存在 `/data`，无需配置环境变量；如需调整宿主机端口或持久化目录，直接修改 `-p` 与 `-v` 左侧即可。

请按下方“反向代理”示例配置 HTTPS 入口，转发 `/ws` 的 WebSocket 升级请求并设置 `X-Forwarded-Proto: https`，同时保证代理请求体上限不低于后台配置的“单附件上限”（默认 100 MB）。登录 Cookie 始终带有 `Secure` 属性，直接访问 `http://IP:8443` 无法保持登录。

启动后通过 HTTPS 打开站点，按初始化页面提示填写系统标题、首个管理员用户名和密码即可完成初始化。

## 📖 使用说明

### 🔑 初始化、登录与注册

首次启动且尚无管理员时，访问首页会自动进入初始化页面；若服务已暴露在公网，请在启动后尽快完成初始化。

已有账号可直接登录。默认采用邀请注册模式：管理员在“系统 → 注册与邀请”中设定邀请有效期和可用次数，生成后可复制注册链接或邀请码并私下发给受邀人，也可随时吊销尚有余量的邀请。受邀人打开注册链接或在登录页切换到邀请注册，填写邀请码、用户名和密码即可加入。管理员开启“公开注册”后，访问站点者可不填邀请码直接注册普通账号；关闭后恢复邀请制，不影响已有账号。

### ⚙️ 系统后台管理

管理员登录后，可在主导航点击“系统”进入专属系统后台（普通成员不可见），所有配置保存在 `/data/seplex.db` 中并实时生效：

- 管理概览：汇总成员、管理员、群聊、设备、消息、有效邀请、附件记录和存储占用，并列出 `seplex.db`、WAL、共享内存等服务器数据文件大小。
- 成员管理：支持按用户名搜索成员，切换管理员与普通成员角色，或移除成员账号。
- 群聊管理：支持搜索群聊并查看成员数、有效/总消息数与附件空间占用，可为任意群聊配置按天自动清空策略或解散群聊。
- 权限管理：独立控制普通成员是否允许互相私聊、是否允许私聊管理员、是否允许创建群聊，切换后即时同步到在线客户端（管理员不受限制）。
- 注册与邀请：管理公开注册开关、邀请码创建与吊销。
- 服务器文件：列出加密附件元数据（上传者、大小、创建时间、关联群聊/私聊，以及正常、缺失或未登记状态），不提供内容下载。

在“系统 → 系统设置”中可调整以下全局参数：

| 设置项 | 默认值 | 说明 |
| --- | --- | --- |
| 系统标题 | `Seplex` | 显示在登录页、导航栏和浏览器标签页。 |
| 单附件上限（MB） | `100` | 单个密文附件的大小上限（1–4096 MB）。 |
| 每群人数上限 | `50` | 每群人数上限，含群主（1–1000 人）。 |
| 登录会话有效期（天） | `30` | 新登录会话的 Cookie 与数据库有效期（1–365 天）。 |
| 信任反向代理转发头 | 关闭 | 仅在可信代理后按需开启，详见下方反向代理说明。 |

### 💬 私聊、群聊与消息互动

在会话列表中可选择“发起私聊”或“创建群聊”（若管理员关闭了对应权限，普通成员入口会自动隐藏）。创建群聊时填写群名并选择成员，创建者自动成为群主；群主可在群信息面板修改群名、上传或移除群头像、添加或移除成员，并配置群聊按天自动清空历史消息（可选是否立即清理已超期的旧消息）。成员退出群聊时，若为群主则自动移交群主身份给最早加入的剩余成员，最后一人退出时自动解散群聊。

私聊与群聊的消息交互一致：

- 文字与 Markdown：桌面端按 Enter 发送、Shift+Enter 换行；支持标题、引用、有序/无序列表、任务清单、加粗/斜体/删除线、行内代码、带一键复制按钮的围栏代码块、安全链接以及常用表情插入。
- 图文与视频混发：通过附件按钮选择、剪贴板粘贴或桌面端拖入图片/视频，可同时附带文字说明发送；接收端在本机解密，点击图片放大查看，视频在会话内播放。
- 引用、编辑与表情回应：通过消息悬浮菜单或右键/长按操作可引用回复指定消息、添加或取消快捷表情回应、编辑自己发出的消息（修改后会标注“已编辑”，管理员可查看本人所在会话中加密留存的编辑历史）或撤回消息（群主不能代他人撤回）。
- 状态反馈：私聊显示对方在线状态、正在输入提示与单/双勾已读回执，群聊显示已查看人数。

### 🔥 阅后即焚

在发送选项中可为下一条消息开启“查看一次”或秒级倒计时（预设 3、5、10、30、60 秒，或自定义 1–86400 秒），发出后选项自动复位。

正文默认隐藏。点击查看后，客户端先拉取密文，待文本解密成功、图片加载完成或视频首帧就绪后才向服务端确认查看；拉取或解密失败不会启动倒计时。群聊按账号分别计时，同一账号的多台设备共享首次确认的期限，且全局或会话保留期限依然有效。

- 查看一次（`view_once`）：关闭已展示的内容时立即请求销毁；群聊中一人关闭不影响其他成员。若销毁请求未送达，服务端在该账号首次确认查看 1800 秒后兜底清理。
- 秒级倒计时（`seconds`）：倒计时结束后关闭显示并请求销毁，提前关闭不会重置计时。

### ⏳ 定时自动删除

消息保留策略按单条消息、会话默认、全局默认的顺序生效，单条期限不能超过当前生效的默认期限。全局与会话偏好保存在本机，修改仅影响之后发送的消息；群聊按天自动清空策略保存在服务端，由群主或系统管理员统一设置。

- 全局默认：点击导航栏个人头像（移动端点击“我”）进入“个人资料与偏好”，选择永久保留或预设时长（1 分钟、5 分钟、30 分钟、1 小时、24 小时、7 天、30 天）。
- 会话与单条：在聊天页发送选项中修改“会话默认保留”或“下一条保留”，可跟随上级默认、选择预设、自定义秒数或指定未来的日期时间；单条设置发送后自动恢复为跟随会话默认。

### 🔎 个人偏好、设备管理与安全核验

点击导航栏个人头像（移动端点击“我”）可进入个人设置页：

- 个人资料与偏好：上传、更换或移除个人头像，切换浅色、深色或跟随系统主题（桌面端左侧栏也提供深浅色一键切换），配置默认消息保留时间。
- 我的设备：查看本机及其他已注册设备的身份密钥摘要并移除不再使用的设备。移除远端设备不会擦除对方已保存的本地内容；收到设备密钥变更提醒后请重新核验。
- 退出登录：在“个人资料与偏好”底部选择退出登录并确认，会清除本机密钥、会话状态、本地消息副本与保留偏好，重新登录无法恢复本机历史，也不影响其他设备。

核验设备安全码步骤：

1. 双方从群成员列表选中对方，或在私聊中打开“核验设备安全码”，各自选择对方正在使用的设备。
2. 保持窗口打开，当面或通过可信独立渠道交换临时公钥。
3. 粘贴对方的临时公钥并生成安全码，逐组核对双方显示的六组数字。
4. 全部一致即核验通过；若有差异请暂停发送敏感信息并确认设备身份。多台设备需分别核验。

## 🧠 功能细节

### 🔒 数据流与零明文边界

浏览器先在本地完成加密再上传。服务端通过 WebSocket 推送实时通知，目标设备再按权限拉取密文并在本地解密。聊天内容以私聊密文信封、群密钥信封、群消息密文、密文编辑历史、密文附件 blob 和必要元数据形式持久化。SQLite 启用 WAL 模式，数据库位于 `/data/seplex.db`，加密附件位于 `/data/blobs/`，头像文件位于 `/data/avatars/`。

零明文覆盖消息正文、编辑版本正文与附件内容，不代表元数据匿名。服务端仍可见账号、角色、设备公钥、个人与群聊头像、群名、成员关系、发送者、时间戳、回复关联、表情回应、已读计数、密文大小及保留策略。

### 🗝️ 群聊与私聊加密

每台发送设备为每个群维护独立的 Megolm 出站会话，每条群消息只加密一次，客户端通过 Olm 向当前成员各台活跃设备分发群会话密钥。发送前若检测到成员或设备变动、该会话已发送 100 条消息或已创建满 7 天，客户端自动轮换密钥。

新成员不会获得入群前的会话密钥，无法解密历史消息；被移除的成员立即失去对群消息、密钥与附件的服务端访问权，但已取得的本地副本不会被远程擦除。1:1 私聊使用 Olm 的 X3DH 建立会话并通过 Double Ratchet 棘轮更新密钥，为收件人的每台活跃设备生成独立密文信封。编辑已发送消息时会按相同端到端加密通道重新加密并保留加密历史版本，管理员仅可解密并查看本人参与会话的编辑历史。

### 🖼️ 附件与头像处理

聊天图片由浏览器通过 Canvas 重编码压缩并剥离原 EXIF，生成最长边不超过 1280 像素的主图与 320 像素的缩略图后分别加密；视频直接加密原文件，可能保留拍摄元数据。附件采用 XChaCha20-Poly1305 按 1 MiB 分块认证加密，附加认证数据（AAD）绑定 32 字节文件头、发送端预生成的 `aadId`、块序号与总块数，解密密钥与 `aadId` 随加密消息传递。

个人与群聊头像仅支持 PNG、JPEG 或 WebP，在浏览器端自动居中裁剪并压缩为 256×256 正方形图片（剥离 EXIF，单文件上限 2 MB）后直接存储于 `/data/avatars/`，不参与端到端加密。

### 🧹 销毁与过期清扫

阅后即焚消息在查看前只返回元数据。首次确认查看后服务端记录查看时间：秒级倒计时模式在到期后保留默认 30 秒宽限用于接收客户端销毁请求（不延长展示时长），超过宽限或 `view_once` 1800 秒兜底期限后服务端强制清理。未查看消息仍受定时删除与群聊按天自动清理策略约束。

服务端在读取时即时检查过期状态，并默认每 20 秒执行一次后台清扫。消息撤回、销毁或过期后，原位置仅保留状态提示，不再展示正文。群消息按账号销毁后不影响其他仍有权查看的成员；全部失效、全局过期或发送者撤回后彻底清理对应密文与附件。查看确认由客户端发起，无法阻止被修改的客户端保留副本，也无法防止截屏或外部备份。

### 🛡️ 安全边界与已知限制

- 传输安全：反向代理为浏览器提供 TLS，代理到容器 `8443` 端口的 HTTP 流量应限定在本机或可信内网。
- 纯 Web 客户端无法防御恶意服务端篡改下发的 JavaScript，也无法保护已失陷终端或阻止截屏、复制与另存。
- 设备密钥与本地消息历史依赖浏览器 IndexedDB，不支持跨设备历史同步；仅备份服务端 `/data` 无法恢复本机私钥。
- SAS 安全码需手动交换临时公钥，不支持自动实时交换；前端未注册 Service Worker，不提供离线消息缓存。

### 🔀 反向代理

以下示例假设 Nginx 运行在 Docker 宿主机上。将片段放入已启用 HTTPS 证书的 `server` 块中，`location /` 同时代理网页、HTTP API 与 `/ws`：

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

仅当容器端口只允许可信代理访问，且代理会覆盖客户端传入的转发头时，才可在“系统 → 系统设置”中开启“信任反向代理转发头”，以正确识别原始客户端 IP 与请求协议。

## 🧱 技术栈

- TypeScript：编写前后端代码与共享协议类型。
- Node.js：运行服务端程序与前端构建工具。
- Fastify：提供 HTTP API、静态资源托管、限流与健康检查接口。
- SQLite（better-sqlite3）：持久化账号、群组、密文信封、元数据与系统配置。
- ws：通过 WebSocket 实时推送消息、回执、输入状态及设备事件。
- hash-wasm：使用 Argon2id 对用户密码进行哈希存储。
- React：构建聊天会话、个人设置与系统管理后台界面。
- Vite：提供前端本地开发与生产打包构建。
- Tailwind CSS：实现响应式布局与浅/深色主题设计系统。
- Radix UI：提供无障碍对话框、抽屉、下拉菜单等基础交互原语。
- lucide-react：提供界面矢量图标。
- @matrix-org/olm：通过 WebAssembly 运行 Olm 与 Megolm 端到端加密协议。
- libsodium-wrappers-sumo：使用 XChaCha20-Poly1305 对附件进行分块认证加密。
- idb：管理浏览器 IndexedDB 中的设备密钥、会话状态与本地消息。
- zod：校验前后端 API 请求、WebSocket 帧与配置参数。
- Vitest：运行服务端、前端与共享包的单元测试。
- Docker：提供多阶段单容器镜像构建与运行环境。
- GitHub Actions：执行持续集成校验与多架构容器镜像发布。

## 🗂️ 项目结构

```text
Seplex/
├── .github/           # Issue 模板与 GitHub Actions 工作流
├── apps/
│   ├── server/        # Fastify API、WebSocket、SQLite 与附件存储
│   └── web/           # React 前端、端到端加密逻辑与 IndexedDB 存储
├── packages/
│   └── shared/        # 共享类型、常量与 Zod 校验规则
├── .dockerignore      # Docker 构建排除规则
├── Dockerfile         # 多阶段镜像构建与运行配置
├── compose.yaml       # 单服务 Docker Compose 部署配置
├── eslint.config.js   # ESLint 代码检查配置
├── package.json       # npm 工作区与根脚本入口
├── tsconfig.base.json # 共享 TypeScript 编译配置
├── README.md          # 项目介绍、部署与使用说明
├── SECURITY.md        # 安全问题报告流程
└── LICENSE            # GPL-3.0 许可证
```

## 👨‍💻 本地开发

### 🧰 环境

- 开发平台：Linux、macOS 或 Windows（amd64 / arm64）。
- Node.js：22 或更高版本（随附支持 workspaces 的 npm）。

### 📦 安装与构建

```bash
npm ci
npm run build
```

构建完成后，服务端与前端产物分别位于 `apps/server/dist` 和 `apps/web/dist`。

### 🧪 校验与测试

```bash
npm run lint
npm run typecheck
npm run test
```

### 🐳 本地构建镜像

```bash
docker build -t seplex:local .
```

## 🔐 安全报告

如果发现安全问题，请不要公开披露细节。请优先参考仓库中的 [SECURITY.md](./SECURITY.md) 提交安全报告。

## 📄 许可证

本项目基于 [GPL-3.0](./LICENSE) 开源。

<div align="center">
  <sub>Built with ❤️ by Sunny</sub>
</div>
