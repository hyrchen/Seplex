# 部署指南

本文说明 Sepril 的部署前置条件、一键运行、docker compose 示例、环境变量、证书配置、反向代理、备份、升级与常见问题。配置项与默认值以 [docs/CONTRACT.md](CONTRACT.md) 第 1 节为准。

## 1. 前置条件

- 已安装 Docker（支持 amd64 或 arm64）。
- 宿主机有可写的持久化目录或 Docker 卷（默认 `sepril-data`）。
- 规划好对外访问方式：直连 8443 端口（默认自签 HTTPS），或由反向代理终止 TLS 后转发到容器（`SEPRIL_TLS=off`）。
- 首次启动后需能查看容器日志以获取一次性 `Setup token`。

## 2. 一键运行

```bash
docker run -d --name sepril --restart unless-stopped -p 8443:8443 -v sepril-data:/data ghcr.io/hyrchen/sepril:latest
```

启动后：

```bash
docker logs sepril
```

日志中会出现 `Setup token: <token>` 与初始化地址提示；该 token 同时写入 `/data/setup-token.txt`，用于创建首个管理员，使用后失效且重启不再输出。

验证服务状态：

```bash
curl -k https://127.0.0.1:8443/healthz
# 期望返回 200 与 {"status":"ok"}
```

## 3. docker compose 示例

```yaml
services:
  sepril:
    image: ghcr.io/hyrchen/sepril:latest
    container_name: sepril
    restart: unless-stopped
    ports:
      - "8443:8443"
    volumes:
      - sepril-data:/data
    environment:
      SEPRIL_PORT: "8443"
      SEPRIL_DATA_DIR: "/data"
      SEPRIL_TLS: "on"
      SEPRIL_MAX_UPLOAD_MB: "100"
      SEPRIL_MAX_GROUP_MEMBERS: "50"
      SEPRIL_BURN_GRACE_SECONDS: "30"
      SEPRIL_SESSION_DAYS: "30"
      SEPRIL_EXPIRY_SWEEP_MS: "20000"

volumes:
  sepril-data:
```

启动与查看日志：

```bash
docker compose up -d
docker compose logs -f sepril
```

## 4. 环境变量

以下变量与 [docs/CONTRACT.md](CONTRACT.md) 第 1 节及第 9.1 节一致（PLAN 第 5 节列出的是不含 `SEPRIL_MAX_GROUP_MEMBERS` 的基础子集；`SEPRIL_MAX_GROUP_MEMBERS` 定义在契约第 9.1 节）：

| 变量 | 默认值 | 说明 |
|---|---|---|
| `SEPRIL_HOST` | `0.0.0.0` | 监听地址（本地测试用 `127.0.0.1`） |
| `SEPRIL_PORT` | `8443` | 监听端口 |
| `SEPRIL_DATA_DIR` | `/data` | 数据目录（`sepril.db`、`blobs/`、`certs/`、`setup-token.txt`） |
| `SEPRIL_TLS` | `on` | `on` 启用进程内 HTTPS；`off` 时仅监听 HTTP，供反向代理终止 TLS |
| `SEPRIL_TRUST_PROXY` | 未设置 | 反向代理场景设为 `1`，信任代理传入的协议/客户端信息（如 `X-Forwarded-Proto`） |
| `SEPRIL_MAX_UPLOAD_MB` | `100` | 单个附件密文大小上限（MB），超过返回 `413 PAYLOAD_TOO_LARGE`（群聊与 1:1 附件共用） |
| `SEPRIL_MAX_GROUP_MEMBERS` | `50` | 单个群最大成员人数（含群主），建群与添加成员时校验；超出返回 `400 GROUP_LIMIT_EXCEEDED`。v1 定位小规模私域群，调得过大不符合 v1 产品设计目标 |
| `SEPRIL_BURN_GRACE_SECONDS` | `30` | 阅后即焚（`seconds` 模式，含群阅后即焚共享计时）到期后服务端强制的宽限秒数 |
| `SEPRIL_SESSION_DAYS` | `30` | 登录会话有效期（天） |
| `SEPRIL_EXPIRY_SWEEP_MS` | `20000` | 服务端过期清扫间隔（毫秒，PLAN 建议 15–30 秒量级，默认 20000 即 20 秒） |
| `SEPRIL_WEB_DIR` | 自动解析 `apps/web/dist` | 前端静态资源目录，容器内默认已打包，一般无需设置 |

说明：

- 修改 `SEPRIL_PORT` 时，容器端口映射与健康检查目标需同步调整。
- 所有业务数据集中在 `SEPRIL_DATA_DIR`（默认 `/data`），包括群表、群会话密钥信封、群消息密文与群附件 blob。
- 修改 `SEPRIL_MAX_GROUP_MEMBERS` 后需重建/重启容器生效；调小该值不会自动移除已超限群中的现有成员，但会影响后续超上限的加人操作（具体边界以服务端实现为准）。
- 会话 Cookie 的 `Secure` 属性固定开启（不随 `SEPRIL_TLS` 关闭而改变）：反代模式对外必须使用 HTTPS，否则浏览器不会发送会话 Cookie。

## 5. 证书

### 5.1 默认自签证书

首次启动且未提供自定义证书时，服务端会在 `$SEPRIL_DATA_DIR/certs/` 下自动生成自签证书并持久化复用（SAN 含 `localhost`、`127.0.0.1`、`::1` 与主机名）。浏览器首次访问 `https://<host>:8443` 会显示证书不受信任警告：

- 测试或内网环境可手动确认继续访问。
- 若希望消除警告，可导入 `certs/` 下的证书到操作系统或浏览器的受信任根证书中（仅应在自己控制的设备上这样做）。

### 5.2 自定义证书

将证书与私钥分别挂载或放置为：

```text
$SEPRIL_DATA_DIR/certs/fullchain.pem
$SEPRIL_DATA_DIR/certs/privkey.pem
```

服务端优先使用这两份文件；存在时不再生成自签证书。例如：

```bash
docker run -d --name sepril --restart unless-stopped \
  -p 8443:8443 \
  -v sepril-data:/data \
  -v /path/to/fullchain.pem:/data/certs/fullchain.pem:ro \
  -v /path/to/privkey.pem:/data/certs/privkey.pem:ro \
  ghcr.io/hyrchen/sepril:latest
```

请确保证书链与私钥匹配、权限仅容器可读，并在更新证书后重启容器生效。

> 构建说明：若 GHCR 镜像尚未发布，需先按 [docs/PLAN.md](PLAN.md) 第 5 节规划在根目录 `docker/Dockerfile` 完成多阶段构建后本地构建镜像（例如 `docker build -f docker/Dockerfile -t sepril:local .`）；`docker/` 目录与 GHCR 发布工作流属于阶段 3 交付物。

## 6. 反向代理

由反向代理（如 Nginx、Caddy 等）对外提供 HTTPS 时：

- 容器设置 `SEPRIL_TLS=off`（仅监听 HTTP，默认端口仍为 `8443`）。
- 设置 `SEPRIL_TRUST_PROXY=1`，使应用信任代理传入的协议与客户端信息。
- 代理必须转发 WebSocket（路径 `/ws`，正确传递 `Upgrade` / `Connection` 头）。
- 代理需设置 `X-Forwarded-Proto https`，使会话 Cookie 的 `Secure` 属性在生产 HTTPS 场景正常工作。
- 保持会话 Cookie 为 `HttpOnly; Secure; SameSite=Strict; Path=/`，不要在代理层剥离或改写。

示例（Nginx 片段，按实际域名与证书路径调整）：

```nginx
server {
    listen 443 ssl http2;
    server_name chat.example.com;

    ssl_certificate     /etc/letsencrypt/live/chat.example.com/fullchain.pem;
    ssl_certificate_key /etc/letsencrypt/live/chat.example.com/privkey.pem;

    location / {
        proxy_pass http://127.0.0.1:8443;
        proxy_http_version 1.1;
        proxy_set_header Host $host;
        proxy_set_header X-Forwarded-Proto https;
        proxy_set_header X-Forwarded-For $proxy_add_x_forwarded_for;
        proxy_set_header Upgrade $http_upgrade;
        proxy_set_header Connection "upgrade";
    }
}
```

注意：

- 上传大小限制由应用层 `SEPRIL_MAX_UPLOAD_MB` 控制（默认 100 MB），代理层如有 `client_max_body_size` 等限制，应设置为不小于该值（考虑请求开销可略大于该值，如 `110m`），否则大附件会被代理拒绝；群聊与 1:1 附件上传都走同一接口 `POST /api/attachments`。
- 反向代理下必须通过 HTTPS 对外提供服务：会话 Cookie 的 `Secure` 属性在所有模式下固定开启，纯 HTTP 访问会导致浏览器不发送会话 Cookie，表现为登录后接口仍返回 `401`。不要在公网暴露明文 HTTP 入口。
- 代理的读超时/空闲超时需允许 WebSocket 长连接与心跳保活，否则群消息与密钥分发通知的实时推送可能中断（客户端仍可通过 REST 重新拉取补偿）。

## 7. 数据备份

全部持久化数据位于 `/data`（`sepril.db`、`blobs/`、`certs/` 等）：

```bash
docker stop sepril
docker run --rm -v sepril-data:/data -v "$(pwd)":/backup alpine \
  tar czf /backup/sepril-backup.tar.gz -C /data .
docker start sepril
```

如使用绑定挂载目录，直接打包该目录即可；建议停容器后备份以获得一致快照（SQLite 使用 WAL 模式）。

注意：

- 备份包含 `certs/` 中的私钥与数据库中的密文信封、附件 blob 等密钥材料相关数据，需妥善保管并限制访问；虽然数据库不含消息明文，但泄露备份仍可能暴露元数据与密文。
- 恢复时将备份解压回 `/data` 并保持目录属主/权限，再启动容器。
- 初始化完成前备份 `/data/setup-token.txt` 会包含一次性凭证，注意不要留存或外传。

## 8. 升级与回滚

升级：

```bash
docker pull ghcr.io/hyrchen/sepril:latest
docker stop sepril && docker rm sepril
docker run -d --name sepril --restart unless-stopped -p 8443:8443 -v sepril-data:/data ghcr.io/hyrchen/sepril:latest
```

- 镜像提供 `latest`、`sha-<短sha>` 与版本标签；生产环境可考虑固定版本或 `sha-<短sha>` 标签便于回滚。
- 启动时服务端会执行数据库迁移，数据结构变更在兼容范围内自动完成；升级前建议先按第 7 节备份 `/data`。
- 回滚：停止并删除容器（保留数据卷），改用旧版本镜像启动；若新版本已执行不可逆迁移，恢复升级前的 `/data` 备份。

## 9. 数据卷与权限

- 推荐使用命名卷 `sepril-data` 挂载到 `/data`；也可使用宿主机目录绑定挂载（如 `-v /srv/sepril:/data`）。
- 容器进程需要对 `$SEPRIL_DATA_DIR` 具备读写权限；绑定挂载时注意宿主机目录权限与容器用户一致。
- 除 `/data` 外，容器无需其他持久化路径；`/data/certs` 保存证书，`/data/blobs` 保存附件密文，不对外提供静态访问。

## 10. 健康检查

- 端点：`GET /healthz`，无需鉴权，返回 `200 {"status":"ok"}`。
- 容器内置镜像级 `HEALTHCHECK` 指向本机 8443；`SEPRIL_TLS=off` 时按监听协议自适应或跳过 TLS 校验。
- 手工检查：

```bash
curl -k https://127.0.0.1:8443/healthz
# SEPRIL_TLS=off 时：
curl http://127.0.0.1:8443/healthz
```

## 11. 常见问题

**端口被占用（`address already in use`）**
宿主机 8443 已被其他进程占用。停止占用进程，或仅调整宿主机端口映射（例如 `-p 9443:8443`，容器内仍监听 8443）。若确需修改容器内监听端口（`SEPRIL_PORT`），需同步调整端口映射，并注意镜像内置健康检查默认指向本机 8443。

**浏览器提示证书不受信任**
默认使用自签证书，属于预期行为。可按第 5.1 节确认继续访问或导入自签证书；生产环境建议使用自定义证书或反向代理 HTTPS（第 5.2、6 节）。反向代理场景还需确认已设置 `X-Forwarded-Proto https`，否则 Secure Cookie 可能无法正常下发。

**上传大附件失败（`413 PAYLOAD_TOO_LARGE`）**
单附件密文上限由 `SEPRIL_MAX_UPLOAD_MB` 控制（默认 100）。调大该变量需同步检查反向代理的请求体大小限制，并注意服务端磁盘空间。0 字节上传返回 `400`。

**首次启动没看到 `Setup token`**
初始化完成后 token 会被删除且重启不再输出。若 `/data/setup-token.txt` 已不存在且管理员已创建，请直接使用管理员账号登录；若需要重新初始化，只能清空数据目录后重新部署（会丢失现有数据）。

**容器重启后数据是否保留**
只要 `/data` 挂载到持久化卷或目录，数据库、附件 blob、证书与邀请/账号数据均会保留。

**反向代理下 WebSocket 连接失败**
确认代理已转发 `/ws` 路径的 `Upgrade` 与 `Connection` 头，并在容器设置 `SEPRIL_TRUST_PROXY=1`；同时确认未在代理层终止长连接。
