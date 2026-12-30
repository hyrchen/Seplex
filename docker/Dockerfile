FROM node:22-bookworm-slim AS manifests
WORKDIR /app

# 各平台在目标架构下安装原生模块；预编译包缺失时用镜像内的 Node 头文件编译。
RUN apt-get update \
  && apt-get install -y --no-install-recommends python3 make g++ \
  && rm -rf /var/lib/apt/lists/*
ENV npm_config_nodedir=/usr/local
COPY package.json package-lock.json .npmrc ./
COPY apps/server/package.json apps/server/
COPY apps/web/package.json apps/web/
COPY packages/shared/package.json packages/shared/

FROM manifests AS build
RUN npm ci --no-audit --no-fund
COPY tsconfig.base.json ./
COPY packages/shared packages/shared
COPY apps/server apps/server
COPY apps/web apps/web
RUN npm run build && test -s apps/web/dist/index.html

FROM manifests AS production-deps
RUN npm ci --omit=dev --workspace=@sepril/server --workspace=@sepril/shared --no-audit --no-fund \
  && node -e "new (require('better-sqlite3'))(':memory:').close()"

FROM node:22-bookworm-slim AS runtime
ENV NODE_ENV=production \
    SEPRIL_DATA_DIR=/data \
    SEPRIL_PORT=8443 \
    SEPRIL_HOST=0.0.0.0 \
    HOME=/home/node
WORKDIR /app
RUN command -v setpriv && mkdir /data && chown node:node /data
COPY --from=production-deps /app/node_modules ./node_modules
COPY --from=build /app/packages/shared/package.json ./packages/shared/
COPY --from=build /app/packages/shared/dist ./packages/shared/dist
COPY --from=build /app/apps/server/package.json ./apps/server/
COPY --from=build /app/apps/server/dist ./apps/server/dist
COPY --from=build /app/apps/web/dist ./apps/web/dist
COPY --chmod=0755 docker/entrypoint.sh /usr/local/bin/sepril-entrypoint.sh

VOLUME ["/data"]
EXPOSE 8443
HEALTHCHECK --interval=30s --timeout=5s --start-period=15s --retries=3 \
  CMD node -e "const protocol = process.env.SEPRIL_TLS === 'off' ? 'http' : 'https'; \
    require(protocol).get({ host: '127.0.0.1', port: process.env.SEPRIL_PORT || 8443, path: '/healthz', rejectUnauthorized: false }, \
      res => process.exit(res.statusCode === 200 ? 0 : 1)).on('error', () => process.exit(1))"

ENTRYPOINT ["sepril-entrypoint.sh"]
CMD ["node", "apps/server/dist/index.js"]
