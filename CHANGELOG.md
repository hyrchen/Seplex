# 变更记录

本文件记录 Sepril 的版本变更，格式参考 Keep a Changelog（中文）。项目目前处于 v1（P0，群聊为首要场景）开发阶段，尚未发布正式版本，因此不列出版本号与发布日期。

## [Unreleased]

### 已完成

- 工程脚手架：npm workspaces（`apps/server`、`apps/web`、`packages/shared`）与统一脚本 `build`、`typecheck`、`test`、`lint`；TypeScript 严格模式、ESLint 与 Prettier 配置。
- 共享基础协议（`packages/shared`）：用户名/密码校验 schema、阅后即焚（`off` / `view_once` / `seconds`）与保留策略（`forever` / `duration` / `at`）schema 及预设常量、1:1 API 请求/响应类型、错误码常量、基础 WebSocket 事件名常量。
- 协议与配置契约冻结（`docs/CONTRACT.md`）：REST / WebSocket / 环境变量 / 数据表定义，**包含第 9 节群聊契约（v1.1 追加，明确群聊为首要场景）**：Megolm 群加密 + Olm 会话密钥分发、成员上限 `SEPRIL_MAX_GROUP_MEMBERS`（默认 50）、群主自动转移、群共享阅后即焚计时、群会话密钥与群消息端点、5 张群表与群 WebSocket 事件。
- 需求基线更新（`docs/PLAN.md`）：确认群聊（小规模私域群，默认上限 50 人）为 P0 首要场景，1:1 私聊（Olm）保留为补充；新增阶段 1b（群聊服务端扩展）、阶段 2a-g（Megolm 群聊加密内核）与阶段 2b（以群聊为主的界面）拆分与验收要求。
- 服务端 1:1 核心能力（`apps/server`）：配置与 TLS（自签/自定义证书）、SQLite（WAL）迁移、bootstrap 一次性管理员初始化、Argon2id 密码哈希与 Cookie 会话、限流、邀请码、设备公钥与 one-time keys、1:1 消息信封存取、撤回、阅后即焚 reveal/destroy 与过期清扫（含 1800s 兜底）、附件流式上传下载与归属鉴权、WebSocket 与静态资源服务、安全响应头与脱敏日志、`/healthz`。
- 前端加密与数据基础模块（`apps/web/src/core`）：Olm 设备与 1:1 会话封装、SAS 相关基础、附件分块加密/解密与策略处理等基础模块（具体接口与完成度以源码和测试为准）。
- CI 工作流（`.github/workflows/ci.yml`）：push / PR 触发，安装依赖并执行 lint、typecheck、test、build。
- 黑盒测试脚本（`tests/blackbox/`）：1:1 账号/认证/设备/消息/阅后即焚/保留与附件/WebSocket/安全头与日志测试脚本，以及按契约第 9 节编写的群聊测试脚本 `09-groups.mjs`（覆盖群 CRUD、成员与上限、owner 转移、密钥信封、共享阅后即焚、撤回、附件与事件）。
- 文档按“群聊为主”更新：`README.md`、`docs/ARCHITECTURE.md`、`docs/SECURITY.md`、`docs/DEPLOY.md`、`docs/USAGE.md` 与 `CHANGELOG.md` 均以群聊为首要场景重写或补充，并补充群聊威胁模型、`SEPRIL_MAX_GROUP_MEMBERS` 与群聊使用说明。

### 计划中

- **阶段 1b 群聊服务端扩展（首要）**：新增 `groups`、`group_members`、`group_session_keys`、`group_messages`、`group_message_attachments` 5 张表与迁移；实现 `/api/groups` 系列 REST 端点（群 CRUD、仅 owner 改群名/加人/移除他人、本人退群、owner 退群自动转移给最早加入剩余成员、群空删除、非成员 404、`GROUP_LIMIT_EXCEEDED`）；群会话密钥 Olm 信封存取与按设备定向拉取；群消息单份 Megolm 密文存取、共享计时 reveal/destroy、撤回、过期清扫与 1800s/宽限兜底；群附件当前成员下载鉴权与级联删除；`SEPRIL_MAX_GROUP_MEMBERS` 环境变量读取与 `group.*` 系列 WebSocket 事件广播；共享包补充群接口 schema、常量与类型。
- **阶段 2a-g 群聊加密内核（首要）**：基于 `@matrix-org/olm` 的 `OutboundGroupSession` / `InboundGroupSession` 封装；群会话密钥经 Olm 1:1 信封按目标设备分发与导入；成员变更（加人、移除、退群）触发新出站会话轮换并仅向当前群成员设备重新分发；入站会话与群会话密钥状态在 IndexedDB 的持久化与恢复；多设备互解、加入前消息不可解、移除后新会话不可解等单元与集成测试。
- **阶段 2b 以群聊为主的前端界面与联调**：群聊列表与群聊页作为登录后首要入口；建群、改群名、加人、移除成员、退群与群主转移提示界面；群文字/图片/视频消息（上传进度、加密附件播放与下载）、群阅后即焚占位/查看浮层与共享倒计时提示、群定时删除（全局/群会话/单条）设置与撤回；群成员与设备安全码（SAS）核验、密钥变更提示、设备吊销、退出清除本地数据、响应式布局与 PWA 清单；复用同一聊天组件接入 1:1 私聊（Olm 会话）入口并完成群聊与 1:1 联调（阶段 2c）。
- **阶段 3 Docker 与发布**：根目录 `docker/Dockerfile` 多阶段构建（含 Olm WASM 等静态资源打包）与 entrypoint、`.github/workflows/docker-publish.yml`、单容器一键 `docker run`、内置 `HEALTHCHECK`（兼容 `SEPRIL_TLS=off` 与自定义端口）、amd64/arm64 多架构镜像推送 GHCR（`latest`、`sha-<短sha>` 与版本标签）；`tests/blackbox` 群聊用例与 Docker 冒烟全量通过。
- **文档定稿核对**：在群聊服务端、Megolm 内核与前端界面实现完成后，对照实际 UI 入口名称、接口字段、环境变量与迁移细节逐项核对本文档与其余文档（PLAN 阶段 5 验收）。
