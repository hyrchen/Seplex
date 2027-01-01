import tailwindcss from '@tailwindcss/vite';
import { fileURLToPath } from 'node:url';
import react from '@vitejs/plugin-react';
import { createRequire } from 'node:module';
import { readFileSync } from 'node:fs';
import { defineConfig } from 'vite';

const resolve = createRequire(import.meta.url).resolve;
// 使用原版经典脚本：Olm 3.2.15 的 init(opts) 写入非严格模式全局变量。
const assets = new Map(
  ['olm.js', 'olm.wasm'].map((name) => [
    '/olm/' + name,
    readFileSync(resolve('@matrix-org/olm/' + name)),
  ]),
);
export default defineConfig({
  plugins: [
    react(),
    tailwindcss(),
    {
      name: 'seplex-local-olm',
      configureServer(server) {
        server.middlewares.use((req, res, next) => {
          const path = req.url ?? '';
          const asset = assets.get(path);
          if (!asset) return next();
          res.setHeader(
            'Content-Type',
            path.endsWith('.wasm') ? 'application/wasm' : 'text/javascript',
          );
          res.end(asset);
        });
      },
      generateBundle() {
        for (const [path, source] of assets)
          this.emitFile({ type: 'asset', fileName: path.slice(1), source });
      },
    },
  ],
  // 0.7.16 的 ESM 包引用了缺失的相对路径，统一选择同包 CJS 入口。
  resolve: {
    alias: {
      '@': fileURLToPath(new URL('./src', import.meta.url)),
      'libsodium-wrappers-sumo': resolve('libsodium-wrappers-sumo'),
      'libsodium-sumo': resolve('libsodium-sumo'),
    },
  },
  build: { outDir: 'dist' },
});
