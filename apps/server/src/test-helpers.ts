import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import type { AddressInfo } from 'node:net';
import type { FastifyInstance } from 'fastify';
import { buildApp, type BuildAppOptions } from './index.js';

export interface TestServer {
  app: FastifyInstance;
  dataDir: string;
  baseUrl: string;
  wsUrl: string;
  tls: boolean;
  logs: string[];
  stdoutLines: string[];
  close: () => Promise<void>;
}

export async function startTestServer(
  opts: {
    dataDir?: string;
    tls?: boolean;
    overrides?: BuildAppOptions['config'];
    env?: NodeJS.ProcessEnv;
    clock?: () => number;
    enableSweep?: boolean;
  } = {},
): Promise<TestServer> {
  const ownDir = !opts.dataDir;
  const dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'sepril-test-'));
  const logs: string[] = [];
  const stdoutLines: string[] = [];
  const tls = opts.tls ?? false;
  const app = await buildApp({
    env: {
      SEPRIL_HOST: '127.0.0.1',
      SEPRIL_PORT: '0',
      SEPRIL_DATA_DIR: dataDir,
      SEPRIL_TLS: tls ? 'on' : 'off',
      SEPRIL_WEB_DIR: 'off',
      ...opts.env,
    },
    config: { host: '127.0.0.1', port: 0, ...opts.overrides },
    logStream: { write: (c) => logs.push(String(c)) },
    stdout: (line) => stdoutLines.push(line),
    clock: opts.clock,
    enableSweep: opts.enableSweep,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address() as AddressInfo;
  const scheme = tls ? 'https' : 'http';
  const baseUrl = `${scheme}://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}`;
  return {
    app,
    dataDir,
    baseUrl,
    wsUrl,
    tls,
    logs,
    stdoutLines,
    close: async () => {
      await app.close();
      if (ownDir) fs.rmSync(dataDir, { recursive: true, force: true, maxRetries: 2 });
    },
  };
}

export interface ApiClient {
  cookie?: string;
  deviceId?: string;
  request: (
    method: string,
    url: string,
    body?: unknown,
    extraHeaders?: Record<string, string>,
  ) => Promise<{
    status: number;
    data: unknown;
    headers: Record<string, string | string[] | undefined>;
  }>;
}

export function createApiClient(baseUrl: string, cookie?: string, deviceId?: string): ApiClient {
  const client: ApiClient = {
    cookie,
    deviceId,
    request: async (method, url, body, extraHeaders = {}) => {
      const headers: Record<string, string> = {
        'x-sepril-client': 'web',
        ...extraHeaders,
      };
      if (body !== undefined && !(body instanceof Uint8Array) && !Buffer.isBuffer(body)) {
        headers['content-type'] = 'application/json';
      }
      if (client.cookie) headers.cookie = client.cookie;
      if (client.deviceId && !('x-sepril-device-id' in headers))
        headers['x-sepril-device-id'] = client.deviceId;
      const res = await fetch(`${baseUrl}${url}`, {
        method,
        headers,
        body:
          body === undefined
            ? undefined
            : body instanceof Uint8Array || Buffer.isBuffer(body)
              ? Uint8Array.from(body)
              : JSON.stringify(body),
      });
      const setCookies = res.headers.getSetCookie?.() ?? [];
      if (setCookies.length) {
        const sc = setCookies.find((c) => c.startsWith('sepril_session='));
        if (sc) {
          const val = sc.split(';')[0]?.split('=')[1] ?? '';
          client.cookie = val ? `sepril_session=${val}` : undefined;
        }
      }
      let data: unknown = null;
      const text = await res.text();
      if (text) {
        try {
          data = JSON.parse(text);
        } catch {
          data = text;
        }
      }
      const outHeaders: Record<string, string | string[] | undefined> = {};
      res.headers.forEach((v, k) => {
        outHeaders[k] = v;
      });
      return { status: res.status, data, headers: outHeaders };
    },
  };
  return client;
}

export function randomKeyB64(byteOffset = 0): string {
  const buf = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) buf[i] = (i + byteOffset) % 256;
  return buf.toString('base64');
}
