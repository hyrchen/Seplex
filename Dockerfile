FROM --platform=$BUILDPLATFORM node:22-bookworm-slim AS build
WORKDIR /app
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
# 仅在宿主机原生架构编译纯 JS/TS 与前端静态资源，多架构镜像共享产物，避免在 QEMU 下重复打包。
RUN --mount=type=cache,target=/root/.npm,id=npm-build \
  npm ci --no-audit --no-fund --ignore-scripts
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web
RUN npm run build && test -s apps/web/dist/index.html
# 发版构建时按需将 tag 写入服务端 package.json，运行时零环境变量读取。
ARG APP_VERSION=""
RUN if [ -n "$APP_VERSION" ]; then \
      node -e 'const fs=require("node:fs");const p="apps/server/package.json";const pkg=JSON.parse(fs.readFileSync(p,"utf8"));const v=process.argv[1].replace(/^v/i,"").trim();if(v){pkg.version=v;fs.writeFileSync(p,JSON.stringify(pkg,null,2)+"\n");}' "$APP_VERSION"; \
    fi

FROM node:22-bookworm-slim AS production-deps
ARG TARGETARCH
WORKDIR /app
ENV npm_config_nodedir=/usr/local
COPY package.json package-lock.json ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/
# 各平台在目标架构下安装生产依赖；优先使用预编译原生模块，缺失时再按需安装编译工具链回退。
RUN --mount=type=cache,target=/root/.npm,id=npm-prod-${TARGETARCH} \
  sh -euxc ' \
    if ! npm ci --omit=dev --workspace=@seplex/server --workspace=@seplex/shared --no-audit --no-fund; then \
      apt-get update && apt-get install -y --no-install-recommends python3 make g++ && rm -rf /var/lib/apt/lists/*; \
      npm ci --omit=dev --workspace=@seplex/server --workspace=@seplex/shared --no-audit --no-fund; \
    fi \
    && node -e "new (require(\"better-sqlite3\"))(\":memory:\").close()" \
  '

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    HOME=/home/node
WORKDIR /app
RUN mkdir /data && chown node:node /data \
  && printf '%s\n' \
    '#!/bin/sh' \
    'set -eu' \
    'if [ "$(id -u)" = "0" ]; then' \
    '  mkdir -p /data' \
    '  find /data \( ! -user node -o ! -group node \) -exec chown node:node {} +' \
    '  exec setpriv --reuid="$(id -u node)" --regid="$(id -g node)" --init-groups -- "$@"' \
    'fi' \
    'exec "$@"' \
    > /usr/local/bin/docker-entrypoint.sh \
  && chmod 755 /usr/local/bin/docker-entrypoint.sh \
  && sh -n /usr/local/bin/docker-entrypoint.sh \
  && setpriv --reuid="$(id -u node)" --regid="$(id -g node)" --init-groups -- true
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/server/package.json ./apps/server/
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist

VOLUME ["/data"]
EXPOSE 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "require('node:http').get('http://127.0.0.1:8443/healthz', \
      res => process.exit(res.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

ENTRYPOINT ["/usr/local/bin/docker-entrypoint.sh"]
CMD ["node", "apps/server/dist/index.js"]
