import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import { expect } from 'vitest';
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
  logs: string[];
  close: () => Promise<void>;
}

export async function startTestServer(
  opts: {
    dataDir?: string;
    overrides?: BuildAppOptions['config'];
    clock?: () => number;
    enableSweep?: boolean;
    appVersion?: string;
    updateFetch?: typeof fetch;
  } = {},
): Promise<TestServer> {
  const ownDir = !opts.dataDir;
  const dataDir = opts.dataDir ?? fs.mkdtempSync(path.join(os.tmpdir(), 'seplex-test-'));
  const logs: string[] = [];
  const app = await buildApp({
    config: { host: '127.0.0.1', port: 0, dataDir, webDir: null, ...opts.overrides },
    logStream: { write: (c) => logs.push(String(c)) },
    clock: opts.clock,
    enableSweep: opts.enableSweep,
    appVersion: opts.appVersion,
    updateFetch: opts.updateFetch,
  });
  await app.listen({ host: '127.0.0.1', port: 0 });
  const addr = app.server.address() as AddressInfo;
  const baseUrl = `http://127.0.0.1:${addr.port}`;
  const wsUrl = `ws://127.0.0.1:${addr.port}`;
  return {
    app,
    dataDir,
    baseUrl,
    wsUrl,
    logs,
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
        'x-seplex-client': 'web',
        ...extraHeaders,
      };
      if (body !== undefined && !(body instanceof Uint8Array) && !Buffer.isBuffer(body)) {
        headers['content-type'] = 'application/json';
      }
      if (client.cookie) headers.cookie = client.cookie;
      if (client.deviceId && !('x-seplex-device-id' in headers))
        headers['x-seplex-device-id'] = client.deviceId;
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
        const sc = setCookies.find((c) => c.startsWith('seplex_session='));
        if (sc) {
          const val = sc.split(';')[0]?.split('=')[1] ?? '';
          client.cookie = val ? `seplex_session=${val}` : undefined;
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

export const ADMIN = { username: 'admin_user', password: 'AdminPass1234!' };
export const BOB = { username: 'bob_0001', password: 'BobPass12345!' };

export async function setupAdmin(s: TestServer, creds = ADMIN) {
  const client = createApiClient(s.baseUrl);
  const res = await client.request('POST', '/api/setup/admin', creds);
  expect(res.status).toBe(201);
  return { client, adminId: (res.data as { user: { id: string } }).user.id };
}

export async function makeUser(s: TestServer, admin: ApiClient, creds: typeof BOB) {
  const inv = await admin.request('POST', '/api/invites', {});
  expect(inv.status).toBe(201);
  const inviteCode = (inv.data as { invite: { code: string } }).invite.code;
  const client = createApiClient(s.baseUrl);
  const reg = await client.request('POST', '/api/auth/register', { ...creds, inviteCode });
  expect(reg.status).toBe(201);
  return { client, userId: (reg.data as { user: { id: string } }).user.id, inviteCode };
}

export async function addDevice(client: ApiClient, name: string, offset = 1, keyCount = 2) {
  const res = await client.request('POST', '/api/devices', {
    name,
    identityKey: randomKeyB64(offset),
    oneTimeKeys: Array.from({ length: keyCount }, (_, i) => ({
      keyId: `k${i + 1}`, key: randomKeyB64(offset + i + 1),
    })),
  });
  expect(res.status).toBe(201);
  client.deviceId = (res.data as { device: { id: string } }).device.id;
  return client.deviceId;
}

export async function registerActor(s: TestServer, username: string, admin?: ApiClient) {
  const creds = { username, password: 'password1234' };
  const account = admin ? await makeUser(s, admin, creds) : await setupAdmin(s, creds);
  const id = 'userId' in account ? account.userId : account.adminId;
  const deviceId = await addDevice(account.client, username, 0, 1);
  return Object.assign(account.client, { id, deviceId });
}

function messageDefaults(senderDeviceId: string) {
  return {
    senderDeviceId,
    clientMessageId: randomUUID(),
    burn: { mode: 'off' },
    retention: { mode: 'forever' },
  };
}

export function groupMessage(senderDeviceId: string) {
  return { ...messageDefaults(senderDeviceId), sessionId: 'session', ciphertext: 'c2VjcmV0' };
}

export function envelope(recipientDeviceId: string, ciphertext = 'c2VjcmV0', olmType = 0) {
  return { recipientDeviceId, olmType, ciphertext };
}

export function directMessage(
  senderDeviceId: string,
  toUserId: string,
  envelopes: ReturnType<typeof envelope>[],
) {
  return { ...messageDefaults(senderDeviceId), toUserId, envelopes };
}

export function randomKeyB64(byteOffset = 0): string {
  const buf = Buffer.alloc(32);
  for (let i = 0; i < 32; i++) buf[i] = (i + byteOffset) % 256;
  return buf.toString('base64');
}
