import crypto from 'node:crypto';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { openDatabase, type Db } from './db.js';
import {
  buildVapidAuthHeader,
  createPushDispatcher,
  encryptWebPushPayload,
  ensureVapidKeys,
} from './push.js';

const tempDirs: string[] = [];

function createTempDb(): Db {
  const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'seplex-push-test-'));
  tempDirs.push(dir);
  return openDatabase(dir);
}

afterEach(() => {
  while (tempDirs.length > 0) {
    const dir = tempDirs.pop()!;
    fs.rmSync(dir, { recursive: true, force: true });
  }
});

describe('零依赖 Web Push (RFC 8291 / RFC 8292)', () => {
  it('自动生成并持久化 VAPID P-256 密钥对，且生成有效 ES256 签名头', () => {
    const db = createTempDb();
    try {
      const k1 = ensureVapidKeys(db);
      const k2 = ensureVapidKeys(db);
      expect(k1).toEqual(k2);

      const rawPub = Buffer.from(k1.publicKey, 'base64url');
      expect(rawPub.length).toBe(65);
      expect(rawPub[0]).toBe(0x04);

      const authHeader = buildVapidAuthHeader('https://fcm.googleapis.com/fcm/send/abc', k1, 1700000000);
      const match = /^vapid t=([^.,]+)\.([^.,]+)\.([^.,]+), k=(.+)$/.exec(authHeader);
      expect(match).not.toBeNull();
      const [, hB64, pB64, sigB64, pubB64] = match!;
      expect(pubB64).toBe(k1.publicKey);
      expect(JSON.parse(Buffer.from(hB64!, 'base64url').toString('utf8'))).toEqual({
        typ: 'JWT',
        alg: 'ES256',
      });
      expect(JSON.parse(Buffer.from(pB64!, 'base64url').toString('utf8'))).toEqual({
        aud: 'https://fcm.googleapis.com',
        exp: 1700000000 + 12 * 3600,
        sub: 'mailto:admin@seplex.local',
      });

      const pubKey = crypto.createPublicKey({
        key: {
          kty: 'EC',
          crv: 'P-256',
          x: rawPub.subarray(1, 33).toString('base64url'),
          y: rawPub.subarray(33, 65).toString('base64url'),
        },
        format: 'jwk',
      });
      const verified = crypto.verify(
        'sha256',
        Buffer.from(`${hB64}.${pB64}`),
        { key: pubKey, dsaEncoding: 'ieee-p1363' },
        Buffer.from(sigB64!, 'base64url'),
      );
      expect(verified).toBe(true);
    } finally {
      db.close();
    }
  });

  it('RFC 8291 aes128gcm 加密载荷可由订阅端 ECDH 密钥正确解密还原', () => {
    const ua = crypto.createECDH('prime256v1');
    ua.generateKeys();
    const clientPub = ua.getPublicKey();
    const authSecret = crypto.randomBytes(16);

    const message = Buffer.from(
      JSON.stringify({ title: 'Seplex', body: '收到一条新的加密消息', url: '#/chat' }),
      'utf8',
    );
    const body = encryptWebPushPayload(
      message,
      clientPub.toString('base64url'),
      authSecret.toString('base64url'),
    );

    // 解析 RFC 8188 / RFC 8291 头部并解密校验
    const salt = body.subarray(0, 16);
    const rs = body.readUInt32BE(16);
    const idLen = body[20]!;
    expect(rs).toBe(4096);
    expect(idLen).toBe(65);
    const serverPub = body.subarray(21, 21 + idLen);
    const ciphertextWithTag = body.subarray(21 + idLen);
    const ciphertext = ciphertextWithTag.subarray(0, -16);
    const tag = ciphertextWithTag.subarray(-16);

    const sharedSecret = ua.computeSecret(serverPub);
    const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), clientPub, serverPub]);
    const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));
    const cek = Buffer.from(
      crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
    );
    const nonce = Buffer.from(
      crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
    );

    const decipher = crypto.createDecipheriv('aes-128-gcm', cek, nonce);
    decipher.setAuthTag(tag);
    const decrypted = Buffer.concat([decipher.update(ciphertext), decipher.final()]);
    expect(decrypted[decrypted.length - 1]).toBe(0x02);
    expect(decrypted.subarray(0, -1).toString('utf8')).toBe(message.toString('utf8'));
  });

  it('分发器跳过已免打扰会话并自动清理 410 失效订阅', async () => {
    const db = createTempDb();
    try {
      const now = new Date().toISOString();
      db.prepare(
        'INSERT INTO users(id, username, password_hash, role, created_at) VALUES (?, ?, ?, ?, ?)',
      ).run('u1', 'alice', 'hash', 'user', now);

      const ua = crypto.createECDH('prime256v1');
      ua.generateKeys();
      const p256dh = ua.getPublicKey().toString('base64url');
      const auth = crypto.randomBytes(16).toString('base64url');

      db.prepare(
        'INSERT INTO push_subscriptions(id, user_id, endpoint, p256dh, auth, created_at) VALUES (?, ?, ?, ?, ?, ?)',
      ).run('sub-1', 'u1', 'https://push.example/expired', p256dh, auth, now);

      const mockFetch = vi.fn<typeof fetch>().mockResolvedValue(new Response(null, { status: 410 }));
      const dispatcher = createPushDispatcher(db, mockFetch);

      // 1. 免打扰会话跳过推送
      db.prepare(
        'INSERT INTO room_preferences(user_id, room_key, muted, manual_unread, archived) VALUES (?, ?, 1, 0, 0)',
      ).run('u1', 'room-muted');
      dispatcher.notifyUsers(['u1'], 'room-muted', {
        title: 'Seplex',
        body: '新消息',
        url: '#/chat',
      });
      await new Promise((r) => setTimeout(r, 40));
      expect(mockFetch).not.toHaveBeenCalled();

      // 2. 正常会话触发推送，遇到 410 自动删除失效订阅
      dispatcher.notifyUsers(['u1'], 'room-active', {
        title: 'Seplex',
        body: '新消息',
        url: '#/chat',
      });
      await vi.waitFor(() => {
        expect(mockFetch).toHaveBeenCalledTimes(1);
        const remaining = db.prepare('SELECT COUNT(*) FROM push_subscriptions').pluck().get();
        expect(remaining).toBe(0);
      });
    } finally {
      db.close();
    }
  });
});
