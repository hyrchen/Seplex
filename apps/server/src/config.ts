import path from 'node:path';
import { fileURLToPath } from 'node:url';

export interface ServerConfig {
  host: string;
  port: number;
  dataDir: string;
  trustProxy: boolean;
  maxUploadMb: number;
  maxGroupMembers: number;
  burnGraceSeconds: number;
  sessionDays: number;
  expirySweepMs: number;
  webDir: string | null;
  rateLimitGeneral: number;
  rateLimitStrict: number;
  rateLimitWindowMs: number;
}

export function defaultWebDir(): string {
  const here = path.dirname(fileURLToPath(import.meta.url));
  // src/ 或 dist/ 均位于 apps/server 下，向上两级到 apps。
  return path.resolve(here, '../../web/dist');
}

function numEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isFinite(n) || n < 0) throw new Error(`无效的数字配置: ${raw}`);
  return n;
}

function posIntEnv(raw: string | undefined, fallback: number): number {
  if (raw === undefined || raw === '') return fallback;
  const n = Number(raw);
  if (!Number.isSafeInteger(n) || n <= 0) throw new Error(`无效的正整数配置: ${raw}`);
  return n;
}

export function loadConfig(env: NodeJS.ProcessEnv = process.env): ServerConfig {
  const webRaw = env.SEPLEX_WEB_DIR;
  return {
    host: env.SEPLEX_HOST ?? '0.0.0.0',
    port: numEnv(env.SEPLEX_PORT, 8443),
    dataDir: path.resolve(env.SEPLEX_DATA_DIR ?? '/data'),
    trustProxy: env.SEPLEX_TRUST_PROXY === '1' || env.SEPLEX_TRUST_PROXY === 'true',
    maxUploadMb: numEnv(env.SEPLEX_MAX_UPLOAD_MB, 100),
    maxGroupMembers: posIntEnv(env.SEPLEX_MAX_GROUP_MEMBERS, 50),
    burnGraceSeconds: numEnv(env.SEPLEX_BURN_GRACE_SECONDS, 30),
    sessionDays: numEnv(env.SEPLEX_SESSION_DAYS, 30),
    expirySweepMs: numEnv(env.SEPLEX_EXPIRY_SWEEP_MS, 20000),
    webDir:
      webRaw === 'off' || webRaw === 'none'
        ? null
        : webRaw
          ? path.resolve(webRaw)
          : defaultWebDir(),
    rateLimitGeneral: 300,
    rateLimitStrict: 10,
    rateLimitWindowMs: 60_000,
  };
}
