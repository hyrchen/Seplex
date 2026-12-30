import { pathToFileURL } from 'node:url';
import Fastify, { type FastifyInstance } from 'fastify';

// 阶段 0 最小占位服务：仅提供 /healthz，后续阶段 1 扩展
export function buildApp(): FastifyInstance {
  const app = Fastify({ logger: false });
  app.get('/healthz', async () => ({ status: 'ok' }));
  return app;
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (isMain) {
  const app = buildApp();
  app.listen({ host: '127.0.0.1', port: Number(process.env.PORT ?? 3000) }).catch((err) => {
    console.error(err);
    process.exit(1);
  });
}
