import crypto from 'node:crypto';
import type { Db } from './db.js';

const VAPID_PUBLIC_META = 'vapid_public_key';
const VAPID_PRIVATE_META = 'vapid_private_key';

function toBase64Url(buf: Buffer | Uint8Array): string {
  return Buffer.from(buf).toString('base64url');
}

function fromBase64Url(str: string): Buffer {
  return Buffer.from(str, 'base64url');
}

export interface VapidKeyPair {
  publicKey: string; // 65 字节未压缩 P-256 公钥的 base64url（可直接作为 applicationServerKey）
  privateKeyPem: string;
}

/**
 * 读取或首次自动生成 VAPID P-256 密钥对并持久化到 meta 表。
 */
export function ensureVapidKeys(db: Db): VapidKeyPair {
  const pubRow = db
    .prepare('SELECT value FROM meta WHERE key = ?')
    .get(VAPID_PUBLIC_META) as { value: string } | undefined;
  const privRow = db
    .prepare('SELECT value FROM meta WHERE key = ?')
    .get(VAPID_PRIVATE_META) as { value: string } | undefined;

  if (pubRow?.value && privRow?.value) {
    return { publicKey: pubRow.value, privateKeyPem: privRow.value };
  }

  const { publicKey, privateKey } = crypto.generateKeyPairSync('ec', { namedCurve: 'prime256v1' });
  const jwk = publicKey.export({ format: 'jwk' }) as { x: string; y: string };
  const uncompressed = Buffer.concat([
    Buffer.from([0x04]),
    fromBase64Url(jwk.x),
    fromBase64Url(jwk.y),
  ]);
  const pubB64Url = toBase64Url(uncompressed);
  const privPem = privateKey.export({ type: 'pkcs8', format: 'pem' }).toString();

  db.transaction(() => {
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(
      VAPID_PUBLIC_META,
      pubB64Url,
    );
    db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)').run(
      VAPID_PRIVATE_META,
      privPem,
    );
  })();

  return { publicKey: pubB64Url, privateKeyPem: privPem };
}

/**
 * 按 RFC 8292 生成 VAPID Authorization 头（ES256 + IEEE P1363 签名）。
 */
export function buildVapidAuthHeader(
  endpoint: string,
  vapid: VapidKeyPair,
  nowSec = Math.floor(Date.now() / 1000),
): string {
  const aud = new URL(endpoint).origin;
  const header = toBase64Url(Buffer.from(JSON.stringify({ typ: 'JWT', alg: 'ES256' })));
  const payload = toBase64Url(
    Buffer.from(
      JSON.stringify({
        aud,
        exp: nowSec + 12 * 3600,
        sub: 'mailto:admin@seplex.local',
      }),
    ),
  );
  const signingInput = `${header}.${payload}`;
  const sig = crypto.sign('sha256', Buffer.from(signingInput), {
    key: vapid.privateKeyPem,
    dsaEncoding: 'ieee-p1363',
  });
  return `vapid t=${signingInput}.${toBase64Url(sig)}, k=${vapid.publicKey}`;
}

/**
 * 按 RFC 8291 (aes128gcm) 对 Web Push 载荷执行端到端加密。
 */
export function encryptWebPushPayload(
  plaintext: Buffer,
  clientPublicKeyB64: string,
  authSecretB64: string,
): Buffer {
  const clientPub = fromBase64Url(clientPublicKeyB64);
  const authSecret = fromBase64Url(authSecretB64);
  if (clientPub.length !== 65 || clientPub[0] !== 0x04) {
    throw new Error('无效的 Web Push p256dh 公钥');
  }
  if (authSecret.length !== 16) {
    throw new Error('无效的 Web Push auth 密钥');
  }

  const ecdh = crypto.createECDH('prime256v1');
  ecdh.generateKeys();
  const serverPub = ecdh.getPublicKey();
  const sharedSecret = ecdh.computeSecret(clientPub);
  const salt = crypto.randomBytes(16);

  // IKM = HKDF(salt=auth_secret, ikm=ecdh_secret, info="WebPush: info\0" || ua_pub || as_pub, len=32)
  const keyInfo = Buffer.concat([Buffer.from('WebPush: info\0', 'utf8'), clientPub, serverPub]);
  const ikm = Buffer.from(crypto.hkdfSync('sha256', sharedSecret, authSecret, keyInfo, 32));

  // CEK (16 bytes) & Nonce (12 bytes)
  const cek = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: aes128gcm\0', 'utf8'), 16),
  );
  const nonce = Buffer.from(
    crypto.hkdfSync('sha256', ikm, salt, Buffer.from('Content-Encoding: nonce\0', 'utf8'), 12),
  );

  // 明文附加单字节结束分隔符 0x02（RFC 8188）
  const padded = Buffer.concat([plaintext, Buffer.from([0x02])]);
  const cipher = crypto.createCipheriv('aes-128-gcm', cek, nonce);
  const encrypted = Buffer.concat([cipher.update(padded), cipher.final(), cipher.getAuthTag()]);

  // Header: salt (16) || rs (4, uint32be=4096) || idlen (1, 65) || keyid (65)
  const rs = Buffer.alloc(4);
  rs.writeUInt32BE(4096, 0);
  return Buffer.concat([salt, rs, Buffer.from([serverPub.length]), serverPub, encrypted]);
}

export interface PushNotificationPayload {
  title: string;
  body: string;
  url: string;
  tag?: string;
}

export type PushDispatcher = ReturnType<typeof createPushDispatcher>;

export function createPushDispatcher(
  db: Db,
  fetchImpl: typeof fetch = globalThis.fetch.bind(globalThis),
) {
  const vapid = ensureVapidKeys(db);

  const selectSubs = db.prepare(
    'SELECT id, endpoint, p256dh, auth FROM push_subscriptions WHERE user_id = ?',
  );
  const deleteSubById = db.prepare('DELETE FROM push_subscriptions WHERE id = ?');
  const isMutedStmt = db.prepare(
    'SELECT muted FROM room_preferences WHERE user_id = ? AND room_key = ?',
  );

  async function sendToUser(
    userId: string,
    roomKey: string,
    payload: PushNotificationPayload,
  ): Promise<void> {
    const pref = isMutedStmt.get(userId, roomKey) as { muted: number } | undefined;
    if (pref?.muted === 1) return;

    const subs = selectSubs.all(userId) as Array<{
      id: string;
      endpoint: string;
      p256dh: string;
      auth: string;
    }>;
    if (subs.length === 0) return;

    const rawJson = Buffer.from(JSON.stringify(payload), 'utf8');
    await Promise.allSettled(
      subs.map(async (sub) => {
        try {
          const body = encryptWebPushPayload(rawJson, sub.p256dh, sub.auth);
          const authorization = buildVapidAuthHeader(sub.endpoint, vapid);
          const res = await fetchImpl(sub.endpoint, {
            method: 'POST',
            headers: {
              Authorization: authorization,
              'Content-Encoding': 'aes128gcm',
              'Content-Type': 'application/octet-stream',
              TTL: '86400',
              Urgency: 'high',
            },
            body: new Uint8Array(body),
            signal: AbortSignal.timeout(10_000),
          });
          if (res.status === 404 || res.status === 410) {
            deleteSubById.run(sub.id);
          }
        } catch {
          // 推送服务网络异常不阻断主消息链路
        }
      }),
    );
  }

  return {
    publicKey: vapid.publicKey,
    notifyUsers(userIds: string[], roomKey: string, payload: PushNotificationPayload) {
      for (const uid of userIds) {
        void sendToUser(uid, roomKey, payload);
      }
    },
  };
}
