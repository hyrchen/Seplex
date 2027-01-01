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

export function defaultConfig(): ServerConfig {
  return {
    host: '0.0.0.0',
    port: 8443,
    dataDir: path.resolve('/data'),
    trustProxy: false,
    maxUploadMb: 100,
    maxGroupMembers: 50,
    burnGraceSeconds: 30,
    sessionDays: 30,
    expirySweepMs: 20000,
    webDir: defaultWebDir(),
    rateLimitGeneral: 300,
    rateLimitStrict: 10,
    rateLimitWindowMs: 60_000,
  };
}
