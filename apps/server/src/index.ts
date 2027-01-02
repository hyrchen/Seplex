import { pathToFileURL } from 'node:url';
import crypto from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import Fastify, { type FastifyInstance, type FastifyReply, type FastifyRequest } from 'fastify';
import fastifyCookie from '@fastify/cookie';
import fastifyRateLimit from '@fastify/rate-limit';
import fastifyStatic from '@fastify/static';
import { argon2id, argon2Verify } from 'hash-wasm';
import type { z } from 'zod';
import {
  API_ERROR_CODES,
  AVATAR_MAX_BYTES,
  CLIENT_HEADER,
  CLIENT_HEADER_VALUE,
  DEVICE_HEADER,
  INVITE_DEFAULT_EXPIRES_SECONDS,
  INVITE_MAX_EXPIRES_SECONDS,
  MAX_GROUP_MEMBERS_MAX,
  MAX_GROUP_MEMBERS_MIN,
  MAX_UPLOAD_MB_MAX,
  MAX_UPLOAD_MB_MIN,
  ONE_TIME_KEYS_POOL_MAX,
  REPOSITORY_URL,
  RETENTION_MAX_DURATION_SECONDS,
  SESSION_COOKIE_NAME,
  SESSION_DAYS_MAX,
  SESSION_DAYS_MIN,
  WS_EVENTS,
  adminFilesQuerySchema,
  adminResetPasswordRequestSchema,
  adminSettingsSchema,
  burnPolicySchema,
  changePasswordRequestSchema,
  claimKeysRequestSchema,
  cleanupInvitesRequestSchema,
  clearGroupHistoryRequestSchema,
  createDeviceRequestSchema,
  createInviteRequestSchema,
  createMessageRequestSchema,
  editMessageRequestSchema,
  historyQuerySchema,
  inviteUsagesQuerySchema,
  loginRequestSchema,
  markReadRequestSchema,
  pushSubscriptionRequestSchema,
  registerRequestSchema,
  registrationSettingsSchema,
  renameDeviceRequestSchema,
  reorderFoldersRequestSchema,
  replenishOneTimeKeysRequestSchema,
  retentionPolicySchema,
  saveChatFolderRequestSchema,
  setupAdminRequestSchema,
  toggleReactionRequestSchema,
  updateAdminGroupRequestSchema,
  updateAdminUserRoleRequestSchema,
  updateAdminUserUsernameRequestSchema,
  updateProfileRequestSchema,
  updateRoomPreferenceRequestSchema,
  type AdminFileInfo,
  type AdminGroupInfo,
  type AdminSettings,
  type AdminStorageFile,
  type AdminUpdateCheckResult,
  type AdminUserInfo,
  type BurnPolicy,
  type ChatFolder,
  type InviteInfo,
  type InviteUsageItem,
  type MemberPermissions,
  type MessageMeta,
  type MessageReactionSummary,
  type PinnedMessageInfo,
  type PrivateMessageEditItem,
  type ReactionDetailItem,
  type ReactionDetailUser,
  type RetentionPolicy,
} from '@seplex/shared';
import { defaultConfig, type ServerConfig } from './config.js';
import {
  fetchLatestGitHubRelease,
  normalizeDisplayVersion,
  readServerVersion,
} from './about.js';
import { registerGroups } from './groups.js';
import { createPushDispatcher } from './push.js';
import { messageIdForSend } from './message-id.js';
import { openDatabase, type Db, type MessageRow } from './db.js';
import { AppError, errorPayload } from './errors.js';
import { writeAccessLog, type LogSink } from './logger.js';
import { createWsHub, type WsHub } from './ws.js';

const INVITE_DEFAULT = INVITE_DEFAULT_EXPIRES_SECONDS;
const INVITE_MAX = INVITE_MAX_EXPIRES_SECONDS;
const VIEW_ONCE_FALLBACK_MS = 1800_000;
const ORPHAN_ATTACHMENT_MS = 24 * 3600 * 1000;
const UPDATE_CHECK_CACHE_MS = 5 * 60 * 1000;

export interface BuildAppOptions {
  config?: Partial<ServerConfig>;
  logStream?: LogSink;
  clock?: () => number;
  enableSweep?: boolean;
  appVersion?: string;
  updateFetch?: typeof fetch;
}

interface UserRow {
  id: string;
  username: string;
  display_name: string | null;
  bio: string | null;
  password_hash: string;
  role: 'admin' | 'user';
  avatar_id: string | null;
  created_at: string;
}

interface DeviceRow {
  id: string;
  user_id: string;
  name: string;
  identity_key: string;
  created_at: string;
  last_seen_at: string;
}

function sha256Hex(input: string): string {
  return crypto.createHash('sha256').update(input).digest('hex');
}

function randomToken(bytes = 32): string {
  return crypto.randomBytes(bytes).toString('base64url');
}

// 32 字符无易混字母表（去掉 0/O/1/I），取 byte & 31 无取模偏差，每张卡密 80 bit 熵。
const INVITE_CODE_ALPHABET = 'ABCDEFGHJKLMNPQRSTUVWXYZ23456789';
function generateInviteCode(): string {
  const bytes = crypto.randomBytes(16);
  const groups: string[] = [];
  for (let g = 0; g < 4; g += 1) {
    let part = '';
    for (let i = 0; i < 4; i += 1) {
      part += INVITE_CODE_ALPHABET[bytes[g * 4 + i]! & 31];
    }
    groups.push(part);
  }
  return `SPX-${groups.join('-')}`;
}

async function hashPassword(password: string): Promise<string> {
  const salt = crypto.randomBytes(16);
  return argon2id({
    password,
    salt,
    parallelism: 1,
    iterations: 2,
    memorySize: 19456,
    hashLength: 32,
    outputType: 'encoded',
  });
}

function parseBody<S extends z.ZodTypeAny>(schema: S, body: unknown): z.infer<S> {
  const res = schema.safeParse(body);
  if (!res.success) {
    throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请求参数不合法');
  }
  return res.data as z.infer<S>;
}

function toIso(ms: number): string {
  return new Date(ms).toISOString();
}

function rowToBurn(row: Omit<MessageRow, 'recipient_id'>): BurnPolicy {
  if (row.burn_mode === 'seconds') return { mode: 'seconds', seconds: row.burn_seconds ?? 1 };
  if (row.burn_mode === 'view_once') return { mode: 'view_once' };
  return { mode: 'off' };
}

function rowToRetention(row: Omit<MessageRow, 'recipient_id'>): RetentionPolicy {
  if (row.retention_mode === 'duration') {
    return { mode: 'duration', seconds: row.retention_seconds ?? 60 };
  }
  if (row.retention_mode === 'at') {
    return { mode: 'at', at: row.retention_at ?? row.created_at };
  }
  return { mode: 'forever' };
}

export async function buildApp(options: BuildAppOptions = {}): Promise<FastifyInstance> {
  const defaults = defaultConfig();
  const overrides = options.config ?? {};
  const dataDir = path.resolve(overrides.dataDir ?? defaults.dataDir);
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  const blobsDir = path.join(dataDir, 'blobs');
  fs.mkdirSync(blobsDir, { recursive: true, mode: 0o700 });
  const avatarsDir = path.join(dataDir, 'avatars');
  fs.mkdirSync(avatarsDir, { recursive: true, mode: 0o700 });

  const nowMs = () => (options.clock ? options.clock() : Date.now());
  const db: Db = openDatabase(dataDir);
  const readSetting = db.prepare('SELECT value FROM meta WHERE key = ?').pluck();
  const writeSetting = db.prepare('INSERT OR REPLACE INTO meta(key, value) VALUES (?, ?)');
  const readBoolSetting = (key: string, fallback: boolean): boolean => {
    const raw = readSetting.get(key) as string | undefined;
    if (raw === undefined) return fallback;
    return raw === '1';
  };
  const readIntSetting = (key: string, min: number, max: number, fallback: number): number => {
    const raw = readSetting.get(key) as string | undefined;
    if (raw === undefined) return fallback;
    const n = Number(raw);
    return Number.isSafeInteger(n) && n >= min && n <= max ? n : fallback;
  };
  const config: ServerConfig = {
    ...defaults,
    trustProxy: readSetting.get('setting_trust_proxy') === '1',
    maxUploadMb: readIntSetting(
      'setting_max_upload_mb',
      MAX_UPLOAD_MB_MIN,
      MAX_UPLOAD_MB_MAX,
      defaults.maxUploadMb,
    ),
    maxGroupMembers: readIntSetting(
      'setting_max_group_members',
      MAX_GROUP_MEMBERS_MIN,
      MAX_GROUP_MEMBERS_MAX,
      defaults.maxGroupMembers,
    ),
    sessionDays: readIntSetting(
      'setting_session_days',
      SESSION_DAYS_MIN,
      SESSION_DAYS_MAX,
      defaults.sessionDays,
    ),
    ...overrides,
    dataDir,
    webDir:
      overrides.webDir === undefined
        ? defaults.webDir
        : overrides.webDir
          ? path.resolve(overrides.webDir)
          : null,
  };

  const hasAdmin = () =>
    Boolean(db.prepare("SELECT 1 FROM users WHERE role = 'admin' LIMIT 1").get());

  const app = Fastify({
    logger: false,
    // 动态读取后台配置，使反向代理信任开关保存后立即生效。
    trustProxy: () => config.trustProxy,
    forceCloseConnections: true,
    bodyLimit: 34 * 1024 * 1024,
  });

  await app.register(fastifyCookie);
  // 附件上传直接透传原始流给处理器，边接收边写入磁盘
  app.addContentTypeParser('application/octet-stream', (_req, payload, done) => {
    done(null, payload);
  });
  // 头像上传按二进制缓冲接收（限 2 MB）
  app.addContentTypeParser(
    ['image/png', 'image/jpeg', 'image/webp'],
    { parseAs: 'buffer', bodyLimit: AVATAR_MAX_BYTES },
    (_req, body, done) => {
      done(null, body);
    },
  );

  // 安全响应头
  app.addHook('onSend', async (_req, reply, payload) => {
    reply.header(
      'Content-Security-Policy',
      "default-src 'self'; script-src 'self' 'wasm-unsafe-eval'; style-src 'self' 'unsafe-inline'; img-src 'self' data: blob:; media-src 'self' blob:; connect-src 'self' ws: wss:; font-src 'self'; object-src 'none'; base-uri 'self'; frame-ancestors 'none'; form-action 'self'",
    );
    reply.header('X-Content-Type-Options', 'nosniff');
    reply.header('X-Frame-Options', 'DENY');
    reply.header('Referrer-Policy', 'no-referrer');
    reply.header('Permissions-Policy', 'camera=(), microphone=(self), geolocation=()');
    reply.header('Strict-Transport-Security', 'max-age=63072000; includeSubDomains');
    return payload;
  });

  // 脱敏请求日志（不记录 body/query/cookie/authorization）
  const requestStart = new WeakMap<FastifyRequest, number>();
  app.addHook('onRequest', async (req) => {
    requestStart.set(req, performance.now());
  });
  app.addHook('onResponse', async (req, reply) => {
    const sink = options.logStream ?? process.stdout;
    const start = requestStart.get(req) ?? performance.now();
    const statusCode = reply.statusCode;
    const errCategory = (reply as unknown as { __errorCategory?: string }).__errorCategory;
    writeAccessLog(sink, {
      method: req.method,
      url: req.url,
      statusCode,
      durationMs: performance.now() - start,
      errorCategory: errCategory,
    });
  });

  // 非 GET 请求 CSRF 自定义头校验
  app.addHook('onRequest', async (req) => {
    if (req.method === 'GET') return;
    if (req.headers[CLIENT_HEADER] !== CLIENT_HEADER_VALUE) {
      throw new AppError(403, API_ERROR_CODES.CSRF_REJECTED, '缺少合法的客户端请求头');
    }
  });

  // 限流（在 CSRF 钩子之后注册，使未带头的请求优先返回 403）
  await app.register(fastifyRateLimit, {
    global: true,
    max: config.rateLimitGeneral,
    timeWindow: config.rateLimitWindowMs,
    keyGenerator: (req) => req.ip,
    errorResponseBuilder: () =>
      new AppError(429, API_ERROR_CODES.RATE_LIMITED, '请求过于频繁，请稍后再试'),
  });

  // 通用错误响应与未知 /api 路由
  app.setErrorHandler((err: unknown, req, reply) => {
    const statusCode = (err as { statusCode?: number }).statusCode;
    if (err instanceof AppError) {
      (reply as unknown as { __errorCategory?: string }).__errorCategory = err.code;
      reply.code(err.statusCode).send(errorPayload(err.code, err.message));
      return;
    }
    if (statusCode === 429 || (err as { code?: string })?.code === 'FST_ERR_RATE_LIMIT') {
      (reply as unknown as { __errorCategory?: string }).__errorCategory =
        API_ERROR_CODES.RATE_LIMITED;
      reply.code(429).send(errorPayload(API_ERROR_CODES.RATE_LIMITED, '请求过于频繁，请稍后再试'));
      return;
    }
    if (statusCode === 413 || (err as { code?: string })?.code === 'FST_ERR_BODY_LIMIT') {
      (reply as unknown as { __errorCategory?: string }).__errorCategory =
        API_ERROR_CODES.PAYLOAD_TOO_LARGE;
      reply.code(413).send(errorPayload(API_ERROR_CODES.PAYLOAD_TOO_LARGE, '上传内容超过大小上限'));
      return;
    }
    if (err && typeof err === 'object' && 'validation' in err) {
      (reply as unknown as { __errorCategory?: string }).__errorCategory =
        API_ERROR_CODES.VALIDATION_ERROR;
      reply.code(400).send(errorPayload(API_ERROR_CODES.VALIDATION_ERROR, '请求参数不合法'));
      return;
    }
    if (statusCode && statusCode >= 400 && statusCode < 500) {
      reply
        .code(statusCode)
        .send(errorPayload(API_ERROR_CODES.VALIDATION_ERROR, '请求格式错误或不支持的内容类型'));
      return;
    }
    (reply as unknown as { __errorCategory?: string }).__errorCategory =
      API_ERROR_CODES.INTERNAL_ERROR;
    reply.code(500).send(errorPayload(API_ERROR_CODES.INTERNAL_ERROR, '服务器内部错误'));
  });

  app.setNotFoundHandler((req, reply) => {
    if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
      reply.code(404).send(errorPayload(API_ERROR_CODES.NOT_FOUND, '接口不存在'));
      return;
    }
    if (
      req.method === 'GET' &&
      config.webDir &&
      fs.existsSync(path.join(config.webDir, 'index.html'))
    ) {
      reply.header('Cache-Control', 'no-cache');
      reply.type('text/html; charset=utf-8');
      reply.send(fs.createReadStream(path.join(config.webDir, 'index.html')));
      return;
    }
    reply.code(404).send(errorPayload(API_ERROR_CODES.NOT_FOUND, '资源不存在'));
  });

  // ---------- 会话与用户辅助 ----------
  const getSession = (req: FastifyRequest): { user: UserRow; sessionId: string } | null => {
    const token = req.cookies[SESSION_COOKIE_NAME];
    if (!token) return null;
    const tokenHash = sha256Hex(token);
    const nowIso = toIso(nowMs());
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(nowIso);
    const row = db
      .prepare(
        `SELECT u.*, s.id AS session_id FROM sessions s JOIN users u ON u.id = s.user_id
         WHERE s.token_hash = ? AND s.expires_at > ?`,
      )
      .get(tokenHash, nowIso) as (UserRow & { session_id: string }) | undefined;
    if (!row) return null;
    return {
      user: {
        id: row.id,
        username: row.username,
        display_name: row.display_name ?? null,
        bio: row.bio ?? null,
        password_hash: row.password_hash,
        role: row.role,
        avatar_id: row.avatar_id ?? null,
        created_at: row.created_at,
      },
      sessionId: row.session_id,
    };
  };

  const publicUser = (u: {
    id: string;
    username: string;
    display_name?: string | null;
    bio?: string | null;
    role: string;
    avatar_id?: string | null;
  }) => ({
    id: u.id,
    username: u.username,
    displayName: u.display_name ?? null,
    bio: u.bio ?? null,
    role: u.role,
    avatarId: u.avatar_id ?? null,
  });

  const requireUser = (req: FastifyRequest): UserRow => {
    const s = getSession(req);
    if (!s) throw new AppError(401, API_ERROR_CODES.UNAUTHORIZED, '请先登录');
    return s.user;
  };

  const requireAdmin = (req: FastifyRequest): UserRow => {
    const u = requireUser(req);
    if (u.role !== 'admin')
      throw new AppError(403, API_ERROR_CODES.FORBIDDEN, '仅管理员可执行此操作');
    return u;
  };

  const requireDevice = (user: UserRow, req: FastifyRequest): string => {
    const headerVal = req.headers[DEVICE_HEADER];
    const deviceId = typeof headerVal === 'string' ? headerVal : '';
    if (!deviceId) {
      throw new AppError(403, API_ERROR_CODES.DEVICE_MISMATCH, '缺少当前用户设备标识');
    }
    const row = db
      .prepare('SELECT id FROM devices WHERE id = ? AND user_id = ?')
      .get(deviceId, user.id);
    if (!row) throw new AppError(403, API_ERROR_CODES.DEVICE_MISMATCH, '设备不属于当前用户');
    return deviceId;
  };

  const createSession = (userId: string, reply: FastifyReply) => {
    const token = randomToken(32);
    const id = crypto.randomUUID();
    const created = nowMs();
    const expires = created + config.sessionDays * 24 * 3600 * 1000;
    db.prepare(
      'INSERT INTO sessions(id, user_id, token_hash, created_at, expires_at) VALUES (?, ?, ?, ?, ?)',
    ).run(id, userId, sha256Hex(token), toIso(created), toIso(expires));
    reply.setCookie(SESSION_COOKIE_NAME, token, {
      httpOnly: true,
      secure: true,
      sameSite: 'strict',
      path: '/',
      expires: new Date(expires),
    });
  };

  const clearSession = (req: FastifyRequest, reply: FastifyReply) => {
    const token = req.cookies[SESSION_COOKIE_NAME];
    if (token) db.prepare('DELETE FROM sessions WHERE token_hash = ?').run(sha256Hex(token));
    if (token) hub.disconnect(sha256Hex(token));
    reply.clearCookie(SESSION_COOKIE_NAME, {
      path: '/',
      secure: true,
      httpOnly: true,
      sameSite: 'strict',
    });
  };

  // ---------- WebSocket ----------
  const hub: WsHub = createWsHub({
    db,
    now: () => toIso(nowMs()),
    parseCookies: (header) => app.parseCookie(header),
    hashToken: sha256Hex,
  });

  app.server.on('upgrade', hub.handleUpgrade);

  const touchDeviceByHeader = (req: FastifyRequest, user: UserRow) => {
    const did = req.headers[DEVICE_HEADER];
    if (typeof did === 'string' && did) {
      db.prepare('UPDATE devices SET last_seen_at = ? WHERE id = ? AND user_id = ?').run(
        toIso(nowMs()),
        did,
        user.id,
      );
    }
  };

  // ---------- 附件与头像清理 ----------
  const unlinkBlob = (id: string) => {
    const file = path.join(blobsDir, path.basename(id));
    fs.rmSync(file, { force: true });
  };

  const unlinkAvatar = (id: string | null) => {
    if (!id) return;
    const file = path.join(avatarsDir, path.basename(id));
    fs.rmSync(file, { force: true });
  };

  const detectAvatarExt = (buf: Buffer): 'png' | 'jpg' | 'webp' | null => {
    if (
      buf.length >= 8 &&
      buf[0] === 0x89 &&
      buf[1] === 0x50 &&
      buf[2] === 0x4e &&
      buf[3] === 0x47
    ) {
      return 'png';
    }
    if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
      return 'jpg';
    }
    if (
      buf.length >= 12 &&
      buf.subarray(0, 4).toString('ascii') === 'RIFF' &&
      buf.subarray(8, 12).toString('ascii') === 'WEBP'
    ) {
      return 'webp';
    }
    return null;
  };

  const saveAvatar = (req: FastifyRequest): string => {
    const body = req.body;
    if (!Buffer.isBuffer(body) || body.length === 0) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '请上传有效的图片文件');
    }
    if (body.length > AVATAR_MAX_BYTES) {
      throw new AppError(413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, '头像文件不能超过 2 MB');
    }
    const ext = detectAvatarExt(body);
    if (!ext) {
      throw new AppError(
        400,
        API_ERROR_CODES.VALIDATION_ERROR,
        '头像仅支持 PNG、JPEG 或 WebP 图片',
      );
    }
    const id = `${crypto.randomUUID()}.${ext}`;
    fs.writeFileSync(path.join(avatarsDir, id), body, { mode: 0o600 });
    return id;
  };

  const deleteAttachmentsForMessage = (messageId: string) => {
    const ids = db
      .prepare(
        `SELECT id FROM attachments WHERE message_id = ?
         UNION
         SELECT attachment_id AS id FROM message_attachments WHERE message_id = ?`,
      )
      .all(messageId, messageId) as Array<{ id: string }>;
    const tx = db.transaction(() => {
      for (const { id } of ids) {
        db.prepare('DELETE FROM attachments WHERE id = ?').run(id);
      }
    });
    tx();
    for (const { id } of ids) unlinkBlob(id);
  };

  const isMessageExpired = (
    row: Pick<MessageRow, 'expires_at' | 'revealed_at' | 'burn_mode' | 'burn_seconds'>,
    now: number,
  ): boolean => {
    if (row.expires_at && new Date(row.expires_at).getTime() <= now) return true;
    if (!row.revealed_at) return false;
    const revealedMs = new Date(row.revealed_at).getTime();
    if (row.burn_mode === 'seconds') {
      const secs = row.burn_seconds ?? 0;
      return revealedMs + secs * 1000 + config.burnGraceSeconds * 1000 <= now;
    }
    if (row.burn_mode === 'view_once') {
      return revealedMs + VIEW_ONCE_FALLBACK_MS <= now;
    }
    return false;
  };

  const sweepExpired = (now = nowMs()): number => {
    db.prepare('DELETE FROM sessions WHERE expires_at <= ?').run(toIso(now));
    const rows = db
      .prepare(
        `SELECT * FROM messages WHERE status IN ('active','viewed') AND (expires_at <= ? OR
       (burn_mode='view_once' AND revealed_at <= ?) OR
       (burn_mode='seconds' AND revealed_at <= ?))`,
      )
      .all(
        toIso(now),
        toIso(now - VIEW_ONCE_FALLBACK_MS),
        toIso(now - config.burnGraceSeconds * 1000),
      ) as MessageRow[];
    let expiredCount = 0;
    for (const row of rows) {
      if (!isMessageExpired(row, now)) continue;
      const payload = {
        id: row.id,
        messageId: row.id,
        senderId: row.sender_id,
        recipientId: row.recipient_id,
      };
      const tx = db.transaction(() => {
        deleteAttachmentsForMessage(row.id);
        db.prepare('DELETE FROM message_envelopes WHERE message_id=?').run(row.id);
        db.prepare('DELETE FROM pinned_messages WHERE message_id=?').run(row.id);
        db.prepare("UPDATE messages SET status='destroyed',destroyed_at=? WHERE id=?").run(
          toIso(now),
          row.id,
        );
      });
      tx();
      hub.sendToUser(row.sender_id, WS_EVENTS.MESSAGE_EXPIRED, payload);
      hub.sendToUser(row.recipient_id, WS_EVENTS.MESSAGE_EXPIRED, payload);
      expiredCount += 1;
    }
    expiredCount += sweepGroups(now);
    // 孤儿附件（未绑定消息）超过 24 小时清理
    const cutoff = new Date(now - ORPHAN_ATTACHMENT_MS).toISOString();
    const orphans = db
      .prepare(
        'SELECT id FROM attachments WHERE message_id IS NULL AND group_message_id IS NULL AND created_at <= ?',
      )
      .all(cutoff) as Array<{ id: string }>;
    for (const { id } of orphans) {
      unlinkBlob(id);
      db.prepare(
        'DELETE FROM attachments WHERE id = ? AND message_id IS NULL AND group_message_id IS NULL',
      ).run(id);
    }
    return expiredCount;
  };

  const privateReadCountStmt = db.prepare(
    'SELECT COUNT(*) FROM message_reads WHERE message_id = ? AND user_id != ?',
  );
  const privateReplyCountStmt = db.prepare(
    'SELECT COUNT(*) FROM messages WHERE reply_to_id = ?',
  );
  const privateReactionsStmt = db.prepare(
    `SELECT emoji, COUNT(*) AS count, MAX(CASE WHEN user_id = ? THEN 1 ELSE 0 END) AS reacted
     FROM message_reactions WHERE message_id = ?
     GROUP BY emoji ORDER BY count DESC, MIN(created_at) ASC`,
  );
  const readPrivateReactions = (messageId: string, viewerId: string): MessageReactionSummary[] =>
    (
      privateReactionsStmt.all(viewerId, messageId) as Array<{
        emoji: string;
        count: number;
        reacted: number;
      }>
    ).map((r) => ({ emoji: r.emoji, count: Number(r.count), reacted: r.reacted === 1 }));

  const messageMeta = (
    row: MessageRow,
    viewerId?: string,
    hasAttachments?: boolean,
  ): MessageMeta => {
    const att =
      hasAttachments ??
      Boolean(db.prepare('SELECT 1 FROM attachments WHERE message_id = ? LIMIT 1').get(row.id));
    const otherReads = Number(privateReadCountStmt.pluck().get(row.id, row.sender_id) ?? 0);
    const replyCount = Number(privateReplyCountStmt.pluck().get(row.id) ?? 0);
    return {
      id: row.id,
      senderId: row.sender_id,
      senderDeviceId: row.sender_device_id,
      recipientId: row.recipient_id,
      replyToId: row.reply_to_id,
      replyCount,
      createdAt: row.created_at,
      editedAt: row.edited_at,
      editCount: row.edit_count,
      expiresAt: row.expires_at,
      burn: rowToBurn(row),
      retention: rowToRetention(row),
      status: row.status,
      revealedAt: row.revealed_at,
      recalledAt: row.recalled_at,
      destroyedAt: row.destroyed_at,
      hasAttachments: att,
      readCount: 1 + otherReads,
      reactions: viewerId ? readPrivateReactions(row.id, viewerId) : [],
    };
  };

  const currentPermissions = (): MemberPermissions => ({
    allowMemberPrivateChat: readBoolSetting('perm_member_private_chat', true),
    allowMemberAdminChat: readBoolSetting('perm_member_admin_chat', true),
    allowGroupCreate: readBoolSetting('perm_group_create', true),
  });

  // 发送不触发全局清理，在消息事务内原子校验归属、未绑定状态和孤儿附件期限。
  const claimAttachment = db.prepare(
    `UPDATE attachments SET message_id = ?, group_message_id = ?
     WHERE id = ? AND owner_id = ? AND message_id IS NULL AND group_message_id IS NULL
       AND created_at > ?`,
  );
  const bindAttachment = (
    messageId: string | null,
    groupMessageId: string | null,
    attachmentId: string,
    ownerId: string,
    now: number,
  ) => {
    const cutoff = toIso(now - ORPHAN_ATTACHMENT_MS);
    if (!claimAttachment.run(messageId, groupMessageId, attachmentId, ownerId, cutoff).changes) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '附件归属无效或已被消息绑定');
    }
  };

  const push = createPushDispatcher(db);
  const { sweep: sweepGroups, clearGroupHistory } = registerGroups(app, {
    bindAttachment,
    db,
    hub,
    push,
    config,
    nowMs,
    parseBody,
    rowToBurn,
    rowToRetention,
    requireUser,
    requireDevice,
    canCreateGroup: () => currentPermissions().allowGroupCreate,
    saveAvatar,
    unlinkAvatar,
    sweepExpired,
    unlinkBlob,
    isMessageExpired,
    viewOnceFallbackMs: VIEW_ONCE_FALLBACK_MS,
  });

  // ---------- 健康检查 ----------
  app.get('/healthz', async () => ({ status: 'ok' }));

  // ---------- 初始化、认证、邀请 ----------
  const registrationOpen = () => readSetting.get('public_registration') === '1';
  const currentAdminSettings = (): AdminSettings => ({
    title: String(readSetting.get('system_title') ?? 'Seplex'),
    trustProxy: config.trustProxy,
    maxUploadMb: config.maxUploadMb,
    maxGroupMembers: config.maxGroupMembers,
    sessionDays: config.sessionDays,
    ...currentPermissions(),
  });
  app.get('/api/setup/status', async () => ({
    needsSetup: !hasAdmin(),
    title: readSetting.get('system_title') ?? 'Seplex',
    publicRegistration: registrationOpen(),
    ...currentPermissions(),
  }));
  app.put('/api/settings/registration', async (req) => {
    requireAdmin(req);
    const settings = parseBody(registrationSettingsSchema, req.body);
    writeSetting.run('public_registration', settings.publicRegistration ? '1' : '0');
    // 返回已持久化的状态，不直接把请求体回显到响应（避免反射型 XSS 告警）
    return { publicRegistration: registrationOpen() };
  });
  app.get('/api/admin/settings', async (req) => {
    requireAdmin(req);
    return currentAdminSettings();
  });
  app.put('/api/admin/settings', async (req) => {
    requireAdmin(req);
    const next = parseBody(adminSettingsSchema, req.body);
    const tx = db.transaction(() => {
      writeSetting.run('system_title', next.title);
      writeSetting.run('setting_trust_proxy', next.trustProxy ? '1' : '0');
      writeSetting.run('setting_max_upload_mb', String(next.maxUploadMb));
      writeSetting.run('setting_max_group_members', String(next.maxGroupMembers));
      writeSetting.run('setting_session_days', String(next.sessionDays));
      writeSetting.run('perm_member_private_chat', next.allowMemberPrivateChat ? '1' : '0');
      writeSetting.run('perm_member_admin_chat', next.allowMemberAdminChat ? '1' : '0');
      writeSetting.run('perm_group_create', next.allowGroupCreate ? '1' : '0');
    });
    tx();
    config.trustProxy = next.trustProxy;
    config.maxUploadMb = next.maxUploadMb;
    config.maxGroupMembers = next.maxGroupMembers;
    config.sessionDays = next.sessionDays;
    hub.broadcastAll(WS_EVENTS.SYSTEM_PERMISSIONS, currentPermissions());
    return currentAdminSettings();
  });

  app.post(
    '/api/setup/admin',
    {
      config: { rateLimit: { max: config.rateLimitStrict, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      if (hasAdmin()) {
        throw new AppError(409, API_ERROR_CODES.SETUP_COMPLETED, '管理员已完成初始化');
      }
      const body = parseBody(setupAdminRequestSchema, req.body);
      const passwordHash = await hashPassword(body.password);
      const id = crypto.randomUUID();
      const createdAt = toIso(nowMs());
      const tx = db.transaction(() => {
        if (hasAdmin())
          throw new AppError(409, API_ERROR_CODES.SETUP_COMPLETED, '管理员已完成初始化');
        db.prepare(
          "INSERT INTO users(id, username, password_hash, role, created_at) VALUES (?, ?, ?, 'admin', ?)",
        ).run(id, body.username, passwordHash, createdAt);
        writeSetting.run('system_title', body.title ?? 'Seplex');
        db.prepare('DELETE FROM meta WHERE key = ?').run('bootstrap_token_printed');
      });
      tx.immediate();
      createSession(id, reply);
      reply.code(201);
      return {
        user: {
          id,
          username: body.username,
          displayName: null,
          bio: null,
          role: 'admin',
          avatarId: null,
        },
      };
    },
  );

  app.post(
    '/api/auth/login',
    {
      config: { rateLimit: { max: config.rateLimitStrict, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      const body = parseBody(loginRequestSchema, req.body);
      const row = db.prepare('SELECT * FROM users WHERE username = ?').get(body.username) as
        UserRow | undefined;
      let valid = false;
      if (row) {
        try {
          valid = await argon2Verify({ password: body.password, hash: row.password_hash });
        } catch {
          valid = false;
        }
      } else {
        // 用户不存在时也执行一次哈希，降低时序侧信道差异
        await hashPassword(body.password);
      }
      if (!row || !valid) {
        throw new AppError(401, API_ERROR_CODES.INVALID_CREDENTIALS, '用户名或密码错误');
      }
      createSession(row.id, reply);
      return { user: publicUser(row) };
    },
  );

  app.post('/api/auth/logout', async (req, reply) => {
    requireUser(req);
    clearSession(req, reply);
    reply.code(204).send();
  });

  app.get('/api/auth/me', async (req) => {
    const user = requireUser(req);
    touchDeviceByHeader(req, user);
    return { user: publicUser(user) };
  });

  app.post(
    '/api/auth/register',
    {
      config: { rateLimit: { max: config.rateLimitStrict, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      const body = parseBody(registerRequestSchema, req.body);
      const passwordHash = await hashPassword(body.password);
      const id = crypto.randomUUID();
      const tx = db.transaction(() => {
        const createdAt = toIso(nowMs());
        const inviteCode = body.inviteCode?.trim();
        let claimedInviteId: string | null = null;
        // 持有写锁后再检查开关和有效期；重名等插入失败时一并回滚额度与核销流水。
        if (inviteCode) {
          const claimed = db
            .prepare(
              `
            UPDATE invites SET used_count = used_count + 1, used_at = ?, used_by = ?
            WHERE code = ? AND revoked_at IS NULL AND expires_at > ? AND used_count < max_uses
            RETURNING id
          `,
            )
            .get(createdAt, id, inviteCode, createdAt) as { id: string } | undefined;
          if (!claimed) {
            throw new AppError(400, API_ERROR_CODES.INVITE_INVALID, '邀请码无效、已用完或已过期');
          }
          claimedInviteId = claimed.id;
        } else if (!registrationOpen()) {
          throw new AppError(400, API_ERROR_CODES.INVITE_INVALID, '公开注册已关闭，请填写邀请码');
        }
        db.prepare(
          "INSERT INTO users(id, username, password_hash, role, created_at) VALUES (?, ?, ?, 'user', ?)",
        ).run(id, body.username, passwordHash, createdAt);
        if (claimedInviteId) {
          db.prepare(
            'INSERT INTO invite_usages(id, invite_id, user_id, used_at) VALUES (?, ?, ?, ?)',
          ).run(crypto.randomUUID(), claimedInviteId, id, createdAt);
        }
      });
      try {
        tx.immediate();
      } catch (err) {
        if (err instanceof AppError) throw err;
        if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
          throw new AppError(409, API_ERROR_CODES.USERNAME_TAKEN, '用户名已存在');
        }
        throw err;
      }
      createSession(id, reply);
      reply.code(201);
      return {
        user: {
          id,
          username: body.username,
          displayName: null,
          bio: null,
          role: 'user',
          avatarId: null,
        },
      };
    },
  );

  interface InviteSelectRow {
    id: string;
    code: string;
    note: string | null;
    expires_at: string;
    used_at: string | null;
    used_by: string | null;
    used_by_username: string | null;
    max_uses: number;
    used_count: number;
    created_at: string;
    revoked_at: string | null;
  }

  function mapInviteRow(r: InviteSelectRow): InviteInfo {
    return {
      id: r.id,
      code: r.code,
      note: r.note,
      expiresAt: r.expires_at,
      usedAt: r.used_at,
      usedBy: r.used_by,
      usedByUsername: r.used_by_username,
      maxUses: r.max_uses,
      usedCount: r.used_count,
      remainingUses: r.max_uses - r.used_count,
      createdAt: r.created_at,
      revokedAt: r.revoked_at,
    };
  }

  function getInviteInfo(inviteId: string): InviteInfo | undefined {
    const row = db
      .prepare(
        `
        SELECT
          i.id, i.code, i.note, i.expires_at, i.used_at, i.used_by,
          u.username AS used_by_username,
          i.created_at, i.revoked_at, i.max_uses, i.used_count
        FROM invites i
        LEFT JOIN users u ON u.id = i.used_by
        WHERE i.id = ?
      `,
      )
      .get(inviteId) as InviteSelectRow | undefined;
    return row ? mapInviteRow(row) : undefined;
  }

  app.post(
    '/api/invites',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      const admin = requireAdmin(req);
      const body = parseBody(createInviteRequestSchema, req.body ?? {});
      const expiresIn = body.expiresInSeconds ?? INVITE_DEFAULT;
      if (!Number.isInteger(expiresIn) || expiresIn <= 0 || expiresIn > INVITE_MAX) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '邀请有效期超出允许范围');
      }
      const createdAt = toIso(nowMs());
      const expiresAt = toIso(nowMs() + expiresIn * 1000);
      const { maxUses, count } = body;
      const note = body.note ?? null;
      const insert = db.prepare(
        'INSERT INTO invites(id, code, note, created_by, expires_at, created_at, max_uses) VALUES (?, ?, ?, ?, ?, ?, ?)',
      );
      const created = db.transaction(() => {
        const list: Array<{
          id: string;
          code: string;
          note: string | null;
          expiresAt: string;
          createdAt: string;
          maxUses: number;
          usedCount: number;
          remainingUses: number;
        }> = [];
        for (let i = 0; i < count; i += 1) {
          const id = crypto.randomUUID();
          const code = generateInviteCode();
          insert.run(id, code, note, admin.id, expiresAt, createdAt, maxUses);
          list.push({
            id,
            code,
            note,
            expiresAt,
            createdAt,
            maxUses,
            usedCount: 0,
            remainingUses: maxUses,
          });
        }
        return list;
      }).immediate();
      reply.code(201);
      return {
        invite: created[0]!,
        invites: created,
      };
    },
  );

  app.get('/api/invites', async (req) => {
    requireAdmin(req);
    const rows = db
      .prepare(
        `
        SELECT
          i.id, i.code, i.note, i.expires_at, i.used_at, i.used_by,
          u.username AS used_by_username,
          i.created_at, i.revoked_at, i.max_uses, i.used_count
        FROM invites i
        LEFT JOIN users u ON u.id = i.used_by
        ORDER BY i.created_at DESC, i.rowid DESC
      `,
      )
      .all() as InviteSelectRow[];
    return {
      invites: rows.map(mapInviteRow),
    };
  });

  app.post<{ Params: { id: string } }>('/api/invites/:id/revoke', async (req) => {
    requireAdmin(req);
    const inv = db.prepare('SELECT 1 FROM invites WHERE id = ?').get(req.params.id);
    if (!inv) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '邀请码不存在');
    db.prepare(
      'UPDATE invites SET revoked_at = ? WHERE id = ? AND used_count < max_uses AND revoked_at IS NULL',
    ).run(toIso(nowMs()), req.params.id);
    const updated = getInviteInfo(req.params.id);
    if (!updated) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '邀请码不存在');
    return { invite: updated };
  });

  app.post('/api/invites/cleanup', async (req) => {
    requireAdmin(req);
    const body = parseBody(cleanupInvitesRequestSchema, req.body ?? {});
    const result =
      body.scope === 'revoked'
        ? db.prepare('DELETE FROM invites WHERE revoked_at IS NOT NULL').run()
        : db
            .prepare(
              'DELETE FROM invites WHERE revoked_at IS NOT NULL OR used_count >= max_uses OR expires_at <= ?',
            )
            .run(toIso(nowMs()));
    return { deletedCount: result.changes };
  });

  app.get<{ Params: { id: string } }>('/api/invites/:id/usages', async (req) => {
    requireAdmin(req);
    const exists = db.prepare('SELECT 1 FROM invites WHERE id = ?').get(req.params.id);
    if (!exists) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '邀请码不存在');
    const query = parseBody(inviteUsagesQuerySchema, req.query ?? {});
    const search = query.q ? query.q.toLowerCase().replace(/[\\%_]/g, '\\$&') : '';
    const likePattern = search ? `%${search}%` : '';

    const summary = db
      .prepare(
        'SELECT MIN(used_at) AS first_used_at, MAX(used_at) AS last_used_at FROM invite_usages WHERE invite_id = ?',
      )
      .get(req.params.id) as { first_used_at: string | null; last_used_at: string | null };

    const whereClause = search
      ? "WHERE LOWER(COALESCE(username, '')) LIKE ? ESCAPE '\\' OR LOWER(COALESCE(display_name, '')) LIKE ? ESCAPE '\\'"
      : '';
    const filterArgs = search ? [likePattern, likePattern] : [];

    const total = db
      .prepare(
        `
        WITH ranked AS (
          SELECT
            iu.id,
            iu.user_id,
            u.username,
            u.display_name,
            iu.used_at,
            ROW_NUMBER() OVER (ORDER BY iu.used_at ASC, iu.rowid ASC) AS seq
          FROM invite_usages iu
          LEFT JOIN users u ON u.id = iu.user_id
          WHERE iu.invite_id = ?
        )
        SELECT COUNT(*) FROM ranked ${whereClause}
      `,
      )
      .pluck()
      .get(req.params.id, ...filterArgs) as number;

    const rows = db
      .prepare(
        `
        WITH ranked AS (
          SELECT
            iu.id,
            iu.user_id,
            u.username,
            u.display_name,
            iu.used_at,
            iu.rowid AS sort_rowid,
            ROW_NUMBER() OVER (ORDER BY iu.used_at ASC, iu.rowid ASC) AS seq
          FROM invite_usages iu
          LEFT JOIN users u ON u.id = iu.user_id
          WHERE iu.invite_id = ?
        )
        SELECT id, seq, user_id, username, display_name, used_at
        FROM ranked
        ${whereClause}
        ORDER BY used_at DESC, sort_rowid DESC
        LIMIT ? OFFSET ?
      `,
      )
      .all(req.params.id, ...filterArgs, query.limit, query.offset) as Array<{
      id: string;
      seq: number;
      user_id: string | null;
      username: string | null;
      display_name: string | null;
      used_at: string;
    }>;

    const usages: InviteUsageItem[] = rows.map((r) => ({
      id: r.id,
      seq: r.seq,
      userId: r.user_id,
      username: r.username,
      displayName: r.display_name,
      usedAt: r.used_at,
    }));

    return {
      inviteId: req.params.id,
      total,
      limit: query.limit,
      offset: query.offset,
      firstUsedAt: summary.first_used_at,
      lastUsedAt: summary.last_used_at,
      usages,
    };
  });

  app.delete<{ Params: { id: string } }>('/api/invites/:id', async (req, reply) => {
    requireAdmin(req);
    const inv = db
      .prepare(
        'SELECT id, expires_at, revoked_at, used_count, max_uses FROM invites WHERE id = ?',
      )
      .get(req.params.id) as
      | {
          id: string;
          expires_at: string;
          revoked_at: string | null;
          used_count: number;
          max_uses: number;
        }
      | undefined;
    if (!inv) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '邀请码不存在');
    const isInactive =
      Boolean(inv.revoked_at) ||
      inv.used_count >= inv.max_uses ||
      inv.expires_at <= toIso(nowMs());
    if (!isInactive) {
      throw new AppError(409, API_ERROR_CODES.INVITE_ACTIVE, '有效中的卡密需先吊销后再删除');
    }
    db.prepare('DELETE FROM invites WHERE id = ?').run(req.params.id);
    reply.code(204).send();
  });

  // ---------- 管理员概览与服务器文件 ----------
  const systemFiles = [
    { key: 'database', name: 'seplex.db' },
    { key: 'wal', name: 'seplex.db-wal' },
    { key: 'shm', name: 'seplex.db-shm' },
  ] as const;
  function readSystemFiles(): AdminStorageFile[] {
    return systemFiles.map(({ key, name }) => {
      try {
        const stat = fs.statSync(path.join(config.dataDir, name));
        if (stat.isFile()) return { key, name, size: stat.size, exists: true };
      } catch {
        // 文件尚未创建，按不存在返回。
      }
      return { key, name, size: 0, exists: false };
    });
  }
  function readBlobFiles(): Map<string, { size: number; createdAt: string }> {
    const files = new Map<string, { size: number; createdAt: string }>();
    let entries: fs.Dirent[];
    try {
      entries = fs.readdirSync(blobsDir, { withFileTypes: true });
    } catch (error) {
      if ((error as NodeJS.ErrnoException).code === 'ENOENT') return files;
      throw error;
    }
    for (const entry of entries) {
      if (!entry.isFile() || entry.name.startsWith('.')) continue;
      try {
        const stat = fs.statSync(path.join(blobsDir, entry.name));
        if (stat.isFile())
          files.set(entry.name, { size: stat.size, createdAt: toIso(stat.mtimeMs) });
      } catch {
        // 文件在扫描时可能被清理，下一轮刷新会反映实际状态。
      }
    }
    return files;
  }
  function adminStorage() {
    const blobFiles = readBlobFiles();
    const attachmentIds = db.prepare('SELECT id FROM attachments').pluck().all() as string[];
    const known = new Set(attachmentIds);
    let blobsBytes = 0;
    let orphanFiles = 0;
    for (const [id, file] of blobFiles) {
      blobsBytes += file.size;
      if (!known.has(id)) orphanFiles += 1;
    }
    const missingFiles = attachmentIds.filter((id) => !blobFiles.has(id)).length;
    const files = readSystemFiles();
    return {
      totalBytes: files.reduce((sum, file) => sum + file.size, 0) + blobsBytes,
      blobsBytes,
      blobFiles: blobFiles.size,
      attachmentCount: attachmentIds.length,
      missingFiles,
      orphanFiles,
      systemFiles: files,
    };
  }
  app.get('/api/admin/overview', async (req) => {
    requireAdmin(req);
    sweepExpired();
    const count = (sql: string, ...params: unknown[]) =>
      Number(
        db
          .prepare(sql)
          .pluck()
          .get(...params) ?? 0,
      );
    const privateMessages = count('SELECT COUNT(*) FROM messages');
    const groupMessages = count('SELECT COUNT(*) FROM group_messages');
    const activeMessages =
      count("SELECT COUNT(*) FROM messages WHERE status IN ('active','viewed')") +
      count("SELECT COUNT(*) FROM group_messages WHERE status IN ('active','viewed')");
    const storage = adminStorage();
    return {
      generatedAt: toIso(nowMs()),
      system: {
        title: readSetting.get('system_title') ?? 'Seplex',
        publicRegistration: registrationOpen(),
      },
      counts: {
        users: count('SELECT COUNT(*) FROM users'),
        admins: count("SELECT COUNT(*) FROM users WHERE role = 'admin'"),
        devices: count('SELECT COUNT(*) FROM devices'),
        groups: count('SELECT COUNT(*) FROM groups'),
        messages: { private: privateMessages, group: groupMessages, active: activeMessages },
        invitesActive: count(
          'SELECT COUNT(*) FROM invites WHERE revoked_at IS NULL AND used_count < max_uses AND expires_at > ?',
          toIso(nowMs()),
        ),
        attachments: storage.attachmentCount,
      },
      storage,
    };
  });
  const appVersion = options.appVersion
    ? normalizeDisplayVersion(options.appVersion)
    : readServerVersion();
  let cachedUpdateCheck: { atMs: number; result: AdminUpdateCheckResult } | null = null;
  app.get('/api/admin/about', async (req) => {
    requireAdmin(req);
    return {
      version: appVersion,
      repositoryUrl: REPOSITORY_URL,
      lastUpdateCheck: cachedUpdateCheck?.result ?? null,
    };
  });
  app.post(
    '/api/admin/about/check-update',
    {
      config: { rateLimit: { max: config.rateLimitStrict, timeWindow: config.rateLimitWindowMs } },
    },
    async (req) => {
      requireAdmin(req);
      const now = nowMs();
      if (cachedUpdateCheck && now - cachedUpdateCheck.atMs < UPDATE_CHECK_CACHE_MS) {
        return { ...cachedUpdateCheck.result, cached: true };
      }
      const result = await fetchLatestGitHubRelease({
        currentVersion: appVersion,
        nowIso: toIso(now),
        fetchImpl: options.updateFetch,
      });
      cachedUpdateCheck = { atMs: now, result };
      return result;
    },
  );
  app.get('/api/admin/files', async (req) => {
    requireAdmin(req);
    sweepExpired();
    const { limit, offset } = parseBody(adminFilesQuerySchema, req.query);
    const blobFiles = readBlobFiles();
    const rows = db
      .prepare(
        `SELECT a.id, a.owner_id, u.username AS owner_name, a.size, a.created_at,
                a.message_id, a.group_message_id, gm.group_id, g.name AS group_name
         FROM attachments a
         LEFT JOIN users u ON u.id = a.owner_id
         LEFT JOIN group_messages gm ON gm.id = a.group_message_id
         LEFT JOIN groups g ON g.id = gm.group_id`,
      )
      .all() as Array<{
      id: string;
      owner_id: string;
      owner_name: string | null;
      size: number;
      created_at: string;
      message_id: string | null;
      group_message_id: string | null;
      group_id: string | null;
      group_name: string | null;
    }>;
    const files: AdminFileInfo[] = [];
    const known = new Set<string>();
    for (const row of rows) {
      known.add(row.id);
      const blob = blobFiles.get(row.id);
      files.push({
        id: row.id,
        ownerId: row.owner_id,
        ownerName: row.owner_name ?? null,
        size: blob?.size ?? row.size,
        recordedSize: row.size,
        actualSize: blob?.size ?? null,
        createdAt: row.created_at,
        scope: row.group_message_id ? 'group' : row.message_id ? 'private' : 'unlinked',
        messageId: row.group_message_id ?? row.message_id ?? null,
        groupId: row.group_id ?? null,
        groupName: row.group_name ?? null,
        status: blob ? 'ok' : 'missing',
      });
    }
    for (const [id, blob] of blobFiles) {
      if (known.has(id)) continue;
      files.push({
        id,
        ownerId: null,
        ownerName: null,
        size: blob.size,
        recordedSize: null,
        actualSize: blob.size,
        createdAt: blob.createdAt,
        scope: 'unlinked',
        messageId: null,
        groupId: null,
        groupName: null,
        status: 'orphan',
      });
    }
    files.sort(
      (a, b) => Date.parse(b.createdAt) - Date.parse(a.createdAt) || a.id.localeCompare(b.id),
    );
    return {
      files: files.slice(offset, offset + limit),
      total: files.length,
      limit,
      offset,
    };
  });

  // ---------- 管理员：成员管理与群聊管理 ----------
  app.get('/api/admin/users', async (req) => {
    requireAdmin(req);
    const rows = db
      .prepare(
        `SELECT u.id, u.username, u.role, u.avatar_id AS avatarId, u.created_at AS createdAt,
          (SELECT COUNT(*) FROM devices WHERE user_id = u.id) AS deviceCount,
          (SELECT COUNT(*) FROM group_members WHERE user_id = u.id) AS groupCount,
          (SELECT COUNT(*) FROM messages WHERE sender_id = u.id) +
            (SELECT COUNT(*) FROM group_messages WHERE sender_id = u.id) AS messageCount
         FROM users u
         ORDER BY CASE WHEN u.role = 'admin' THEN 0 ELSE 1 END, u.created_at ASC`,
      )
      .all() as AdminUserInfo[];
    return { users: rows };
  });

  app.patch<{ Params: { id: string } }>('/api/admin/users/:id/role', async (req) => {
    const actor = requireAdmin(req);
    const { role } = parseBody(updateAdminUserRoleRequestSchema, req.body);
    const target = db
      .prepare('SELECT id, username, display_name, bio, role, avatar_id, created_at FROM users WHERE id = ?')
      .get(req.params.id) as UserRow | undefined;
    if (!target) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '成员不存在');
    if (target.id === actor.id) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '不能修改自己的角色');
    }
    if (target.role === 'admin' && role !== 'admin') {
      const adminCount = Number(
        (db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get() as { c: number })
          .c,
      );
      if (adminCount <= 1) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '至少保留一位管理员');
      }
    }
    db.prepare('UPDATE users SET role = ? WHERE id = ?').run(role, target.id);
    hub.broadcastAll(WS_EVENTS.USER_UPDATED, {
      userId: target.id,
      username: target.username,
      displayName: target.display_name ?? null,
      bio: target.bio ?? null,
      avatarId: target.avatar_id ?? null,
      role,
    });
    const updatedUser = db
      .prepare(
        `SELECT u.id, u.username, u.role, u.avatar_id AS avatarId, u.created_at AS createdAt,
          (SELECT COUNT(*) FROM devices WHERE user_id = u.id) AS deviceCount,
          (SELECT COUNT(*) FROM group_members WHERE user_id = u.id) AS groupCount,
          (SELECT COUNT(*) FROM messages WHERE sender_id = u.id) +
            (SELECT COUNT(*) FROM group_messages WHERE sender_id = u.id) AS messageCount
         FROM users u WHERE u.id = ?`,
      )
      .get(target.id) as AdminUserInfo;
    return { user: updatedUser };
  });

  app.patch<{ Params: { id: string } }>('/api/admin/users/:id/username', async (req) => {
    requireAdmin(req);
    const { username } = parseBody(updateAdminUserUsernameRequestSchema, req.body);
    const target = db
      .prepare('SELECT id, username, display_name, bio, role, avatar_id, created_at FROM users WHERE id = ?')
      .get(req.params.id) as UserRow | undefined;
    if (!target) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '成员不存在');
    try {
      db.prepare('UPDATE users SET username = ? WHERE id = ?').run(username, target.id);
    } catch (err) {
      if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw new AppError(409, API_ERROR_CODES.USERNAME_TAKEN, '用户名已存在');
      }
      throw err;
    }
    hub.broadcastAll(WS_EVENTS.USER_UPDATED, {
      userId: target.id,
      username,
      displayName: target.display_name ?? null,
      bio: target.bio ?? null,
      avatarId: target.avatar_id ?? null,
      role: target.role,
    });
    const updatedUser = db
      .prepare(
        `SELECT u.id, u.username, u.role, u.avatar_id AS avatarId, u.created_at AS createdAt,
          (SELECT COUNT(*) FROM devices WHERE user_id = u.id) AS deviceCount,
          (SELECT COUNT(*) FROM group_members WHERE user_id = u.id) AS groupCount,
          (SELECT COUNT(*) FROM messages WHERE sender_id = u.id) +
            (SELECT COUNT(*) FROM group_messages WHERE sender_id = u.id) AS messageCount
         FROM users u WHERE u.id = ?`,
      )
      .get(target.id) as AdminUserInfo;
    return { user: updatedUser };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/users/:id', async (req, reply) => {
    const actor = requireAdmin(req);
    const target = db
      .prepare('SELECT id, username, role, avatar_id FROM users WHERE id = ?')
      .get(req.params.id) as Pick<UserRow, 'id' | 'username' | 'role' | 'avatar_id'> | undefined;
    if (!target) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '成员不存在');
    if (target.id === actor.id) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '不能删除当前登录的管理员账号');
    }
    if (target.role === 'admin') {
      const adminCount = Number(
        (db.prepare("SELECT COUNT(*) AS c FROM users WHERE role = 'admin'").get() as { c: number })
          .c,
      );
      if (adminCount <= 1) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '不能删除最后一位管理员');
      }
    }
    const nowIso = toIso(nowMs());
    const blobsToDelete: string[] = [];
    const avatarsToDelete: string[] = target.avatar_id ? [target.avatar_id] : [];
    const updatedGroups: Array<{
      groupId: string;
      id: string;
      name: string;
      description: string | null;
      announcement: string | null;
      announcementUpdatedAt: string | null;
      announcementUpdatedBy: string | null;
      ownerId: string;
      avatarId: string | null;
      muteAll: boolean;
      allowMemberMentionAll: boolean;
      allowMemberEditName: boolean;
      allowMemberEditDescription: boolean;
      memberIds: string[];
    }> = [];
    db.transaction(() => {
      // 处理该用户创建的群聊：有其他成员则移交群主，否则随账号删除并清理附件
      const ownedGroups = db
        .prepare(
          'SELECT id, name, description, announcement, announcement_updated_at, announcement_updated_by, avatar_id, mute_all, allow_member_mention_all, allow_member_edit_name, allow_member_edit_description FROM groups WHERE owner_id = ?',
        )
        .all(target.id) as Array<{
        id: string;
        name: string;
        description: string | null;
        announcement: string | null;
        announcement_updated_at: string | null;
        announcement_updated_by: string | null;
        avatar_id: string | null;
        mute_all: number;
        allow_member_mention_all: number;
        allow_member_edit_name: number;
        allow_member_edit_description: number;
      }>;
      for (const g of ownedGroups) {
        const others = db
          .prepare(
            'SELECT user_id FROM group_members WHERE group_id = ? AND user_id != ? ORDER BY joined_at, rowid',
          )
          .pluck()
          .all(g.id, target.id) as string[];
        if (others.length === 0) {
          const gFiles = db
            .prepare(
              'DELETE FROM attachments WHERE group_message_id IN (SELECT id FROM group_messages WHERE group_id = ?) RETURNING id',
            )
            .pluck()
            .all(g.id) as string[];
          blobsToDelete.push(...gFiles);
          if (g.avatar_id) avatarsToDelete.push(g.avatar_id);
          db.prepare('DELETE FROM pinned_messages WHERE room_key = ?').run('group:' + g.id);
          db.prepare('DELETE FROM room_preferences WHERE room_key = ?').run('group:' + g.id);
          db.prepare('DELETE FROM groups WHERE id = ?').run(g.id);
        } else {
          const nextOwner = others[0]!;
          db.prepare("UPDATE group_members SET role = 'owner' WHERE group_id = ? AND user_id = ?").run(
            g.id,
            nextOwner,
          );
          db.prepare('UPDATE groups SET owner_id = ?, updated_at = ? WHERE id = ?').run(
            nextOwner,
            nowIso,
            g.id,
          );
          updatedGroups.push({
            groupId: g.id,
            id: g.id,
            name: g.name,
            description: g.description ?? null,
            announcement: g.announcement ?? null,
            announcementUpdatedAt: g.announcement_updated_at ?? null,
            announcementUpdatedBy:
              g.announcement_updated_by === target.id ? null : (g.announcement_updated_by ?? null),
            ownerId: nextOwner,
            avatarId: g.avatar_id ?? null,
            muteAll: g.mute_all === 1,
            allowMemberMentionAll: g.allow_member_mention_all === 1,
            allowMemberEditName: g.allow_member_edit_name === 1,
            allowMemberEditDescription: g.allow_member_edit_description === 1,
            memberIds: others,
          });
        }
      }
      // 收集该用户持有的其余附件，并在删除用户后从磁盘清除
      const ownBlobs = db
        .prepare('SELECT id FROM attachments WHERE owner_id = ?')
        .pluck()
        .all(target.id) as string[];
      blobsToDelete.push(...ownBlobs);
      db.prepare('DELETE FROM users WHERE id = ?').run(target.id);
    })();
    for (const blobId of new Set(blobsToDelete)) unlinkBlob(blobId);
    for (const avatarId of new Set(avatarsToDelete)) unlinkAvatar(avatarId);
    for (const g of updatedGroups) {
      for (const uid of g.memberIds) hub.sendToUser(uid, WS_EVENTS.GROUP_UPDATED, g);
    }
    return reply.code(204).send();
  });

  function readAdminGroup(groupId: string): AdminGroupInfo | undefined {
    return db
      .prepare(
        `SELECT g.id, g.name, g.owner_id AS ownerId,
          COALESCE(u.username, '—') AS ownerName,
          g.avatar_id AS avatarId,
          g.created_at AS createdAt,
          g.updated_at AS updatedAt,
          g.auto_clear_days AS autoClearDays,
          (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) AS memberCount,
          (SELECT COUNT(*) FROM group_messages WHERE group_id = g.id) AS messageCount,
          (SELECT COUNT(*) FROM group_messages WHERE group_id = g.id AND status IN ('active', 'viewed')) AS activeMessageCount,
          (SELECT COUNT(*) FROM attachments a JOIN group_messages gm ON gm.id = a.group_message_id WHERE gm.group_id = g.id) AS attachmentCount,
          COALESCE((SELECT SUM(a.size) FROM attachments a JOIN group_messages gm ON gm.id = a.group_message_id WHERE gm.group_id = g.id), 0) AS storageBytes,
          (SELECT MAX(created_at) FROM group_messages WHERE group_id = g.id) AS lastMessageAt
         FROM groups g
         LEFT JOIN users u ON u.id = g.owner_id
         WHERE g.id = ?`,
      )
      .get(groupId) as AdminGroupInfo | undefined;
  }

  app.get('/api/admin/groups', async (req) => {
    requireAdmin(req);
    sweepExpired();
    const groups = db
      .prepare(
        `SELECT g.id, g.name, g.owner_id AS ownerId,
          COALESCE(u.username, '—') AS ownerName,
          g.avatar_id AS avatarId,
          g.created_at AS createdAt,
          g.updated_at AS updatedAt,
          g.auto_clear_days AS autoClearDays,
          (SELECT COUNT(*) FROM group_members WHERE group_id = g.id) AS memberCount,
          (SELECT COUNT(*) FROM group_messages WHERE group_id = g.id) AS messageCount,
          (SELECT COUNT(*) FROM group_messages WHERE group_id = g.id AND status IN ('active', 'viewed')) AS activeMessageCount,
          (SELECT COUNT(*) FROM attachments a JOIN group_messages gm ON gm.id = a.group_message_id WHERE gm.group_id = g.id) AS attachmentCount,
          COALESCE((SELECT SUM(a.size) FROM attachments a JOIN group_messages gm ON gm.id = a.group_message_id WHERE gm.group_id = g.id), 0) AS storageBytes,
          (SELECT MAX(created_at) FROM group_messages WHERE group_id = g.id) AS lastMessageAt
         FROM groups g
         LEFT JOIN users u ON u.id = g.owner_id
         ORDER BY storageBytes DESC, messageCount DESC, g.created_at DESC`,
      )
      .all() as AdminGroupInfo[];
    const summary = groups.reduce(
      (acc, g) => ({
        totalGroups: acc.totalGroups + 1,
        totalMessages: acc.totalMessages + g.messageCount,
        activeMessages: acc.activeMessages + g.activeMessageCount,
        totalStorageBytes: acc.totalStorageBytes + g.storageBytes,
      }),
      { totalGroups: 0, totalMessages: 0, activeMessages: 0, totalStorageBytes: 0 },
    );
    return { groups, summary };
  });

  app.patch<{ Params: { id: string } }>('/api/admin/groups/:id', async (req) => {
    requireAdmin(req);
    const { autoClearDays, applyToExisting } = parseBody(updateAdminGroupRequestSchema, req.body);
    const existing = db
      .prepare(
        'SELECT id, name, description, announcement, announcement_updated_at, announcement_updated_by, owner_id, avatar_id, mute_all, allow_member_mention_all, allow_member_edit_name, allow_member_edit_description FROM groups WHERE id = ?',
      )
      .get(req.params.id) as
      | {
          id: string;
          name: string;
          description: string | null;
          announcement: string | null;
          announcement_updated_at: string | null;
          announcement_updated_by: string | null;
          owner_id: string;
          avatar_id: string | null;
          mute_all: number;
          allow_member_mention_all: number;
          allow_member_edit_name: number;
          allow_member_edit_description: number;
        }
      | undefined;
    if (!existing) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '群聊不存在');
    const time = toIso(nowMs());
    db.transaction(() => {
      db.prepare('UPDATE groups SET auto_clear_days = ?, updated_at = ? WHERE id = ?').run(
        autoClearDays,
        time,
        existing.id,
      );
      if (applyToExisting && autoClearDays !== null) {
        const ttlMs = autoClearDays * 86_400_000;
        const rows = db
          .prepare(
            `SELECT id, created_at, expires_at FROM group_messages WHERE group_id = ? AND status IN ('active', 'viewed')`,
          )
          .all(existing.id) as Array<{ id: string; created_at: string; expires_at: string | null }>;
        const updateExp = db.prepare('UPDATE group_messages SET expires_at = ? WHERE id = ?');
        for (const row of rows) {
          const candidate = Date.parse(row.created_at) + ttlMs;
          const current = row.expires_at ? Date.parse(row.expires_at) : Infinity;
          if (candidate < current) updateExp.run(toIso(candidate), row.id);
        }
      }
    })();
    if (applyToExisting && autoClearDays !== null) {
      sweepExpired();
    }
    const memberIds = db
      .prepare('SELECT user_id FROM group_members WHERE group_id = ?')
      .pluck()
      .all(existing.id) as string[];
    for (const uid of memberIds) {
      hub.sendToUser(uid, WS_EVENTS.GROUP_UPDATED, {
        groupId: existing.id,
        id: existing.id,
        name: existing.name,
        description: existing.description ?? null,
        announcement: existing.announcement ?? null,
        announcementUpdatedAt: existing.announcement_updated_at ?? null,
        announcementUpdatedBy: existing.announcement_updated_by ?? null,
        ownerId: existing.owner_id,
        avatarId: existing.avatar_id ?? null,
        muteAll: existing.mute_all === 1,
        allowMemberMentionAll: existing.allow_member_mention_all === 1,
        allowMemberEditName: existing.allow_member_edit_name === 1,
        allowMemberEditDescription: existing.allow_member_edit_description === 1,
        memberIds,
      });
    }
    return { group: readAdminGroup(existing.id)! };
  });

  app.post<{ Params: { id: string } }>('/api/admin/groups/:id/clear-history', async (req) => {
    const admin = requireAdmin(req);
    const existing = db.prepare('SELECT id FROM groups WHERE id = ?').get(req.params.id) as
      | { id: string }
      | undefined;
    if (!existing) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '群聊不存在');
    const body = parseBody(clearGroupHistoryRequestSchema, req.body);
    const result = clearGroupHistory(existing.id, admin.id, body);
    return { ...result, group: readAdminGroup(existing.id)! };
  });

  app.delete<{ Params: { id: string } }>('/api/admin/groups/:id', async (req, reply) => {
    requireAdmin(req);
    const existing = db
      .prepare('SELECT id, avatar_id FROM groups WHERE id = ?')
      .get(req.params.id) as { id: string; avatar_id: string | null } | undefined;
    if (!existing) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '群聊不存在');
    const memberIds = db
      .prepare('SELECT user_id FROM group_members WHERE group_id = ?')
      .pluck()
      .all(existing.id) as string[];
    const files = db.transaction(() => {
      const removedFiles = db
        .prepare(
          'DELETE FROM attachments WHERE group_message_id IN (SELECT id FROM group_messages WHERE group_id = ?) RETURNING id',
        )
        .pluck()
        .all(existing.id) as string[];
      db.prepare('DELETE FROM pinned_messages WHERE room_key = ?').run('group:' + existing.id);
      db.prepare('DELETE FROM room_preferences WHERE room_key = ?').run('group:' + existing.id);
      db.prepare('DELETE FROM groups WHERE id = ?').run(existing.id);
      return removedFiles;
    })();
    for (const f of files) unlinkBlob(f);
    unlinkAvatar(existing.avatar_id ?? null);
    for (const uid of memberIds) {
      hub.sendToUser(uid, WS_EVENTS.GROUP_DELETED, { groupId: existing.id, id: existing.id });
    }
    return reply.code(204).send();
  });

  // ---------- 头像管理 ----------
  app.get<{ Params: { id: string } }>('/api/avatars/:id', async (req, reply) => {
    requireUser(req);
    const id = req.params.id;
    const match = /^[a-f0-9]{8}-[a-f0-9]{4}-4[a-f0-9]{3}-[89ab][a-f0-9]{3}-[a-f0-9]{12}\.(png|jpg|webp)$/.exec(id);
    if (!match) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '头像不存在');
    const file = path.join(avatarsDir, path.basename(id));
    if (!fs.existsSync(file)) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '头像不存在');
    const mime =
      match[1] === 'png' ? 'image/png' : match[1] === 'webp' ? 'image/webp' : 'image/jpeg';
    reply.header('Content-Type', mime);
    reply.header('Cache-Control', 'private, max-age=31536000, immutable');
    return reply.send(fs.createReadStream(file));
  });

  app.put('/api/users/me/avatar', async (req) => {
    const user = requireUser(req);
    const avatarId = saveAvatar(req);
    db.prepare('UPDATE users SET avatar_id = ? WHERE id = ?').run(avatarId, user.id);
    unlinkAvatar(user.avatar_id ?? null);
    hub.broadcastAll(WS_EVENTS.USER_UPDATED, {
      userId: user.id,
      username: user.username,
      displayName: user.display_name,
      bio: user.bio,
      avatarId,
      role: user.role,
    });
    return { user: publicUser({ ...user, avatar_id: avatarId }) };
  });

  app.delete('/api/users/me/avatar', async (req) => {
    const user = requireUser(req);
    db.prepare('UPDATE users SET avatar_id = NULL WHERE id = ?').run(user.id);
    unlinkAvatar(user.avatar_id ?? null);
    hub.broadcastAll(WS_EVENTS.USER_UPDATED, {
      userId: user.id,
      username: user.username,
      displayName: user.display_name,
      bio: user.bio,
      avatarId: null,
      role: user.role,
    });
    return { user: publicUser({ ...user, avatar_id: null }) };
  });

  app.patch('/api/users/me/profile', async (req) => {
    const user = requireUser(req);
    const body = parseBody(updateProfileRequestSchema, req.body);
    const nextUsername = body.username === undefined ? user.username : body.username;
    const nextDisplayName =
      body.displayName === undefined
        ? user.display_name
        : body.displayName && body.displayName.trim()
          ? body.displayName.trim()
          : null;
    const nextBio =
      body.bio === undefined
        ? user.bio
        : body.bio && body.bio.trim()
          ? body.bio.trim()
          : null;
    try {
      db.prepare('UPDATE users SET username = ?, display_name = ?, bio = ? WHERE id = ?').run(
        nextUsername,
        nextDisplayName,
        nextBio,
        user.id,
      );
    } catch (err) {
      if ((err as { code?: string }).code === 'SQLITE_CONSTRAINT_UNIQUE') {
        throw new AppError(409, API_ERROR_CODES.USERNAME_TAKEN, '用户名已存在');
      }
      throw err;
    }
    hub.broadcastAll(WS_EVENTS.USER_UPDATED, {
      userId: user.id,
      username: nextUsername,
      displayName: nextDisplayName,
      bio: nextBio,
      avatarId: user.avatar_id,
      role: user.role,
    });
    return {
      user: publicUser({
        ...user,
        username: nextUsername,
        display_name: nextDisplayName,
        bio: nextBio,
      }),
    };
  });

  app.post('/api/users/me/password', async (req) => {
    const sess = getSession(req);
    if (!sess) throw new AppError(401, API_ERROR_CODES.UNAUTHORIZED, '请先登录');
    const body = parseBody(changePasswordRequestSchema, req.body);
    const ok = await argon2Verify({
      password: body.currentPassword,
      hash: sess.user.password_hash,
    });
    if (!ok) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '当前密码不正确');
    }
    const nextHash = await hashPassword(body.newPassword);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextHash, sess.user.id);
      // 保留当前会话，使该账号在其他设备的旧登录会话立即失效
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(
        sess.user.id,
        sess.sessionId,
      );
    })();
    return { ok: true };
  });

  app.post<{ Params: { id: string } }>('/api/admin/users/:id/reset-password', async (req) => {
    requireAdmin(req);
    const body = parseBody(adminResetPasswordRequestSchema, req.body);
    const target = db.prepare('SELECT id FROM users WHERE id = ?').get(req.params.id) as
      | { id: string }
      | undefined;
    if (!target) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '用户不存在');
    const nextHash = await hashPassword(body.newPassword);
    db.transaction(() => {
      db.prepare('UPDATE users SET password_hash = ? WHERE id = ?').run(nextHash, target.id);
      db.prepare('DELETE FROM sessions WHERE user_id = ?').run(target.id);
    })();
    return { ok: true };
  });

  app.get('/api/presence', async (req) => {
    requireUser(req);
    return { onlineUserIds: hub.onlineUserIds() };
  });

  // ---------- 会话偏好（置顶 / 免打扰 / 手动未读）与自定义文件夹 ----------
  app.put<{ Params: { roomKey: string } }>('/api/rooms/:roomKey/preference', async (req) => {
    const user = requireUser(req);
    const rk = decodeURIComponent(req.params.roomKey);
    if (!rk || rk.length > 128) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '会话标识无效');
    }
    const body = parseBody(updateRoomPreferenceRequestSchema, req.body);
    const existing = db
      .prepare(
        'SELECT pinned_at, muted, manual_unread, archived FROM room_preferences WHERE user_id = ? AND room_key = ?',
      )
      .get(user.id, rk) as
      | { pinned_at: string | null; muted: number; manual_unread: number; archived: number }
      | undefined;
    const pinnedAt =
      body.pinned === undefined
        ? (existing?.pinned_at ?? null)
        : body.pinned
          ? (existing?.pinned_at ?? toIso(nowMs()))
          : null;
    const muted = body.muted === undefined ? (existing?.muted ?? 0) : body.muted ? 1 : 0;
    const manualUnread =
      body.manualUnread === undefined
        ? (existing?.manual_unread ?? 0)
        : body.manualUnread
          ? 1
          : 0;
    const archived =
      body.archived === undefined ? (existing?.archived ?? 0) : body.archived ? 1 : 0;
    db.prepare(
      `INSERT INTO room_preferences(user_id, room_key, pinned_at, muted, manual_unread, archived)
       VALUES (?, ?, ?, ?, ?, ?)
       ON CONFLICT(user_id, room_key) DO UPDATE SET
         pinned_at = excluded.pinned_at,
         muted = excluded.muted,
         manual_unread = excluded.manual_unread,
         archived = excluded.archived`,
    ).run(user.id, rk, pinnedAt, muted, manualUnread, archived);
    return {
      preference: {
        roomKey: rk,
        pinnedAt,
        muted: muted === 1,
        manualUnread: manualUnread === 1,
        archived: archived === 1,
      },
    };
  });

  const mapFolder = (row: {
    id: string;
    name: string;
    room_keys: string;
    sort_order: number;
    created_at: string;
  }): ChatFolder => {
    let roomKeys: string[] = [];
    try {
      const parsed = JSON.parse(row.room_keys);
      if (Array.isArray(parsed)) roomKeys = parsed.filter((x): x is string => typeof x === 'string');
    } catch {
      roomKeys = [];
    }
    return {
      id: row.id,
      name: row.name,
      roomKeys,
      sortOrder: row.sort_order,
      createdAt: row.created_at,
    };
  };

  app.get('/api/folders', async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare('SELECT id, name, room_keys, sort_order, created_at FROM chat_folders WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC')
      .all(user.id) as Array<{
      id: string;
      name: string;
      room_keys: string;
      sort_order: number;
      created_at: string;
    }>;
    return { folders: rows.map(mapFolder) };
  });

  app.post('/api/folders', async (req, reply) => {
    const user = requireUser(req);
    const body = parseBody(saveChatFolderRequestSchema, req.body);
    const count = Number(
      db.prepare('SELECT COUNT(*) FROM chat_folders WHERE user_id = ?').pluck().get(user.id) ?? 0,
    );
    if (count >= 20) {
      throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '自定义文件夹最多创建 20 个');
    }
    const id = crypto.randomUUID();
    const createdAt = toIso(nowMs());
    const uniqueKeys = [...new Set(body.roomKeys)];
    db.prepare(
      'INSERT INTO chat_folders(id, user_id, name, room_keys, sort_order, created_at) VALUES (?, ?, ?, ?, ?, ?)',
    ).run(id, user.id, body.name, JSON.stringify(uniqueKeys), count, createdAt);
    reply.code(201);
    return {
      folder: { id, name: body.name, roomKeys: uniqueKeys, sortOrder: count, createdAt },
    };
  });

  app.put<{ Params: { id: string } }>('/api/folders/:id', async (req) => {
    const user = requireUser(req);
    const body = parseBody(saveChatFolderRequestSchema, req.body);
    const uniqueKeys = [...new Set(body.roomKeys)];
    const res = db
      .prepare('UPDATE chat_folders SET name = ?, room_keys = ? WHERE id = ? AND user_id = ?')
      .run(body.name, JSON.stringify(uniqueKeys), req.params.id, user.id);
    if (!res.changes) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '文件夹不存在');
    const row = db
      .prepare('SELECT id, name, room_keys, sort_order, created_at FROM chat_folders WHERE id = ?')
      .get(req.params.id) as {
      id: string;
      name: string;
      room_keys: string;
      sort_order: number;
      created_at: string;
    };
    return { folder: mapFolder(row) };
  });

  app.delete<{ Params: { id: string } }>('/api/folders/:id', async (req, reply) => {
    const user = requireUser(req);
    const res = db
      .prepare('DELETE FROM chat_folders WHERE id = ? AND user_id = ?')
      .run(req.params.id, user.id);
    if (!res.changes) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '文件夹不存在');
    return reply.code(204).send();
  });

  app.put('/api/folders/order', async (req) => {
    const user = requireUser(req);
    const { folderIds } = parseBody(reorderFoldersRequestSchema, req.body);
    const ownedRows = db
      .prepare('SELECT id FROM chat_folders WHERE user_id = ?')
      .pluck()
      .all(user.id) as string[];
    const ownedSet = new Set(ownedRows);
    const ordered = folderIds.filter((fid) => ownedSet.has(fid));
    for (const fid of ownedRows) {
      if (!ordered.includes(fid)) ordered.push(fid);
    }
    const upd = db.prepare('UPDATE chat_folders SET sort_order = ? WHERE id = ? AND user_id = ?');
    db.transaction(() => {
      ordered.forEach((fid, idx) => upd.run(idx, fid, user.id));
    })();
    const rows = db
      .prepare(
        'SELECT id, name, room_keys, sort_order, created_at FROM chat_folders WHERE user_id = ? ORDER BY sort_order ASC, created_at ASC',
      )
      .all(user.id) as Array<{
      id: string;
      name: string;
      room_keys: string;
      sort_order: number;
      created_at: string;
    }>;
    return { folders: rows.map(mapFolder) };
  });

  // ---------- Web Push 离线推送订阅 ----------
  app.get('/api/push/public-key', async (req) => {
    requireUser(req);
    return { publicKey: push.publicKey };
  });

  app.post('/api/push/subscribe', async (req) => {
    const user = requireUser(req);
    const body = parseBody(pushSubscriptionRequestSchema, req.body);
    const rawDev = req.headers[DEVICE_HEADER];
    let deviceId: string | null = null;
    if (typeof rawDev === 'string' && rawDev) {
      const ownDev = db
        .prepare('SELECT id FROM devices WHERE id = ? AND user_id = ?')
        .get(rawDev, user.id) as { id: string } | undefined;
      if (ownDev) deviceId = ownDev.id;
    }
    const id = crypto.randomUUID();
    const createdAt = toIso(nowMs());
    db.prepare(
      `INSERT INTO push_subscriptions(id, user_id, device_id, endpoint, p256dh, auth, created_at)
       VALUES (?, ?, ?, ?, ?, ?, ?)
       ON CONFLICT(endpoint) DO UPDATE SET
         user_id = excluded.user_id,
         device_id = excluded.device_id,
         p256dh = excluded.p256dh,
         auth = excluded.auth,
         created_at = excluded.created_at`,
    ).run(id, user.id, deviceId, body.endpoint, body.keys.p256dh, body.keys.auth, createdAt);
    return { ok: true as const };
  });

  app.delete('/api/push/subscribe', async (req, reply) => {
    const user = requireUser(req);
    const endpoint =
      req.body && typeof req.body === 'object' && 'endpoint' in req.body
        ? String((req.body as { endpoint?: unknown }).endpoint ?? '')
        : '';
    if (endpoint) {
      db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND endpoint = ?').run(
        user.id,
        endpoint,
      );
    } else {
      const rawDev = req.headers[DEVICE_HEADER];
      if (typeof rawDev === 'string' && rawDev) {
        db.prepare('DELETE FROM push_subscriptions WHERE user_id = ? AND device_id = ?').run(
          user.id,
          rawDev,
        );
      } else {
        db.prepare('DELETE FROM push_subscriptions WHERE user_id = ?').run(user.id);
      }
    }
    return reply.code(204).send();
  });

  // ---------- 用户与设备 ----------
  const devicePublic = (d: DeviceRow) => ({
    id: d.id,
    name: d.name,
    identityKey: d.identity_key,
    createdAt: d.created_at,
    lastSeenAt: d.last_seen_at,
  });

  app.get('/api/users', async (req) => {
    requireUser(req);
    const users = db
      .prepare(
        'SELECT id, username, display_name AS displayName, bio, role, avatar_id AS avatarId FROM users ORDER BY created_at ASC',
      )
      .all() as Array<{
      id: string;
      username: string;
      displayName: string | null;
      bio: string | null;
      role: 'admin' | 'user';
      avatarId: string | null;
    }>;
    const devicesByUser = new Map<string, ReturnType<typeof devicePublic>[]>();
    const devices = db.prepare('SELECT * FROM devices ORDER BY created_at, rowid').all() as DeviceRow[];
    for (const device of devices) {
      const list = devicesByUser.get(device.user_id);
      if (list) list.push(devicePublic(device));
      else devicesByUser.set(device.user_id, [devicePublic(device)]);
    }
    return { users: users.map((u) => ({ ...u, devices: devicesByUser.get(u.id) ?? [] })) };
  });

  app.get('/api/devices', async (req) => {
    const user = requireUser(req);
    const rows = db
      .prepare('SELECT * FROM devices WHERE user_id = ? ORDER BY created_at ASC')
      .all(user.id) as DeviceRow[];
    return { devices: rows.map(devicePublic) };
  });

  app.post(
    '/api/devices',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      const user = requireUser(req);
      const body = parseBody(createDeviceRequestSchema, req.body);
      const id = crypto.randomUUID();
      const createdAt = toIso(nowMs());
      const insertKey = db.prepare(
        'INSERT INTO one_time_keys(device_id, key_id, key) VALUES (?, ?, ?)',
      );
      const tx = db.transaction(() => {
        db.prepare(
          'INSERT INTO devices(id, user_id, name, identity_key, created_at, last_seen_at) VALUES (?, ?, ?, ?, ?, ?)',
        ).run(id, user.id, body.name, body.identityKey, createdAt, createdAt);
        for (const k of body.oneTimeKeys) insertKey.run(id, k.keyId, k.key);
      });
      tx();
      hub.broadcastAll(WS_EVENTS.DEVICE_KEY_CHANGED, {
        userId: user.id,
        deviceId: id,
        reason: 'device_added',
      });
      reply.code(201);
      return {
        device: { id, userId: user.id, name: body.name, identityKey: body.identityKey, createdAt },
      };
    },
  );

  app.post(
    '/api/devices/keys/claim',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req) => {
      const user = requireUser(req);
      const claimingDeviceId = requireDevice(user, req);
      const body = parseBody(claimKeysRequestSchema, req.body);
      const result: Array<{
        id: string;
        userId: string;
        identityKey: string;
        oneTimeKey: { keyId: string; key: string } | null;
      }> = [];
      const nowIso = toIso(nowMs());
      const tx = db.transaction(() => {
        for (const targetId of [...new Set(body.deviceIds)]) {
          const dev = db
            .prepare('SELECT id, user_id, identity_key FROM devices WHERE id = ? AND user_id = ?')
            .get(targetId, body.userId) as
            { id: string; user_id: string; identity_key: string } | undefined;
          if (!dev) continue;
          // 选择和标记在同一条语句内完成，已领取的密钥永不再次发放。
          const otpk = db
            .prepare(
              `UPDATE one_time_keys SET claimed_at=?, claimed_by_device=?
            WHERE rowid=(SELECT rowid FROM one_time_keys WHERE device_id=? AND claimed_at IS NULL LIMIT 1)
            RETURNING key_id,key`,
            )
            .get(nowIso, claimingDeviceId, dev.id) as { key_id: string; key: string } | undefined;
          result.push({
            id: dev.id,
            userId: dev.user_id,
            identityKey: dev.identity_key,
            oneTimeKey: otpk ? { keyId: otpk.key_id, key: otpk.key } : null,
          });
        }
      });
      tx();
      return { devices: result };
    },
  );

  app.post<{ Params: { id: string } }>(
    '/api/devices/:id/one-time-keys',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req) => {
      const user = requireUser(req);
      const dev = db
        .prepare('SELECT id FROM devices WHERE id = ? AND user_id = ?')
        .get(req.params.id, user.id);
      if (!dev) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '设备不存在');
      const body = parseBody(replenishOneTimeKeysRequestSchema, req.body);
      const countRow = db
        .prepare(
          'SELECT COUNT(*) AS c FROM one_time_keys WHERE device_id = ? AND claimed_at IS NULL',
        )
        .get(req.params.id) as { c: number };
      const remaining = Math.max(0, ONE_TIME_KEYS_POOL_MAX - countRow.c);
      const toInsert = body.oneTimeKeys.slice(0, remaining);
      const ins = db.prepare(
        'INSERT OR IGNORE INTO one_time_keys(device_id, key_id, key) VALUES (?, ?, ?)',
      );
      const tx = db.transaction(() => {
        for (const k of toInsert) ins.run(req.params.id, k.keyId, k.key);
      });
      tx();
      const after = db
        .prepare(
          'SELECT COUNT(*) AS c FROM one_time_keys WHERE device_id = ? AND claimed_at IS NULL',
        )
        .get(req.params.id) as { c: number };
      return { count: after.c };
    },
  );

  app.patch<{ Params: { id: string } }>('/api/devices/:id', async (req) => {
    const user = requireUser(req);
    const body = parseBody(renameDeviceRequestSchema, req.body);
    const res = db
      .prepare('UPDATE devices SET name = ? WHERE id = ? AND user_id = ?')
      .run(body.name, req.params.id, user.id);
    if (!res.changes) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '设备不存在');
    const row = db
      .prepare('SELECT * FROM devices WHERE id = ? AND user_id = ?')
      .get(req.params.id, user.id) as DeviceRow;
    return { device: devicePublic(row) };
  });

  app.delete('/api/devices/others', async (req) => {
    const sess = getSession(req);
    if (!sess) throw new AppError(401, API_ERROR_CODES.UNAUTHORIZED, '请先登录');
    const currentDeviceId = requireDevice(sess.user, req);
    const others = db
      .prepare('SELECT id FROM devices WHERE user_id = ? AND id != ?')
      .pluck()
      .all(sess.user.id, currentDeviceId) as string[];
    db.transaction(() => {
      db.prepare('DELETE FROM devices WHERE user_id = ? AND id != ?').run(
        sess.user.id,
        currentDeviceId,
      );
      db.prepare('DELETE FROM sessions WHERE user_id = ? AND id != ?').run(
        sess.user.id,
        sess.sessionId,
      );
    })();
    for (const removedId of others) {
      hub.broadcastAll(WS_EVENTS.DEVICE_KEY_CHANGED, {
        userId: sess.user.id,
        deviceId: removedId,
        reason: 'device_removed',
      });
    }
    return { removedCount: others.length };
  });

  app.delete<{ Params: { id: string } }>('/api/devices/:id', async (req, reply) => {
    const user = requireUser(req);
    const dev = db
      .prepare('SELECT id FROM devices WHERE id = ? AND user_id = ?')
      .get(req.params.id, user.id);
    if (!dev) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '设备不存在');
    db.prepare('DELETE FROM devices WHERE id = ?').run(req.params.id);
    hub.broadcastAll(WS_EVENTS.DEVICE_KEY_CHANGED, {
      userId: user.id,
      deviceId: req.params.id,
      reason: 'device_removed',
    });
    reply.code(204).send();
  });

  // ---------- 附件 ----------
  app.post(
    '/api/attachments',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
      // 路由级上限对齐后台可配置最大值，实际单次上限在流式接收时按实时配置校验。
      bodyLimit: MAX_UPLOAD_MB_MAX * 1024 * 1024 + 1024,
    },
    async (req, reply) => {
      const user = requireUser(req);
      requireDevice(user, req);
      const ct = String(req.headers['content-type'] ?? '')
        .split(';')[0]
        ?.trim();
      if (ct !== 'application/octet-stream') {
        throw new AppError(
          400,
          API_ERROR_CODES.VALIDATION_ERROR,
          'Content-Type 须为 application/octet-stream',
        );
      }
      const maxBytes = Math.floor(config.maxUploadMb * 1024 * 1024);
      const contentLength = Number(req.headers['content-length']);
      if (Number.isFinite(contentLength) && contentLength > maxBytes) {
        req.raw.resume();
        throw new AppError(413, API_ERROR_CODES.PAYLOAD_TOO_LARGE, '附件超过大小上限');
      }
      const id = crypto.randomUUID();
      const tmpPath = path.join(blobsDir, `.tmp-${id}`);
      const finalPath = path.join(blobsDir, id);
      let size = 0;
      const file = await fs.promises.open(tmpPath, 'wx', 0o600);
      try {
        try {
          // 超限后仍允许 HTTP 返回 413，不由异步迭代器提前销毁连接。
          for await (const chunk of req.raw.iterator({ destroyOnReturn: false })) {
            size += chunk.length;
            if (size > maxBytes) {
              req.raw.resume();
              throw new AppError(413, 'PAYLOAD_TOO_LARGE', '附件超过大小上限');
            }
            await file.writeFile(chunk);
          }
        } finally {
          await file.close();
        }
        if (!size) throw new AppError(400, 'VALIDATION_ERROR', '附件内容不能为空');
        fs.renameSync(tmpPath, finalPath);
        db.prepare(
          'INSERT INTO attachments(id, owner_id, size, created_at) VALUES (?, ?, ?, ?)',
        ).run(id, user.id, size, toIso(nowMs()));
      } catch (err) {
        fs.rmSync(tmpPath, { force: true });
        fs.rmSync(finalPath, { force: true });
        throw err;
      }
      reply.code(201);
      return { id, size };
    },
  );

  app.get<{ Params: { id: string } }>(
    '/api/attachments/:id',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      const user = requireUser(req);
      sweepExpired();
      const att = db.prepare('SELECT * FROM attachments WHERE id = ?').get(req.params.id) as
        { id: string; owner_id: string; group_message_id: string | null } | undefined;
      if (!att) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '附件不存在');
      let allowed = att.owner_id === user.id;
      // 绑定群消息后，即使是上传者也必须仍在群内。
      if (att.group_message_id) {
        allowed = Boolean(
          db
            .prepare(
              `SELECT 1 FROM group_message_attachments ga
          JOIN group_messages m ON m.id=ga.group_message_id
          JOIN group_members gm ON gm.group_id=m.group_id
          LEFT JOIN group_message_views v ON v.message_id=m.id AND v.user_id=gm.user_id
          WHERE ga.attachment_id=? AND gm.user_id=? AND m.status='active'
            AND (m.burn_mode='off' OR (v.user_id IS NOT NULL AND v.destroyed_at IS NULL))`,
            )
            .get(att.id, user.id),
        );
      } else if (!allowed) {
        const linked = db
          .prepare(
            `SELECT 1 FROM message_attachments ma
             JOIN messages m ON m.id = ma.message_id
             WHERE ma.attachment_id = ? AND (m.sender_id = ? OR m.recipient_id = ?) LIMIT 1`,
          )
          .get(req.params.id, user.id, user.id);
        allowed = Boolean(linked);
      }
      if (!allowed) throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '附件不存在');
      const file = path.join(blobsDir, path.basename(att.id));
      if (!fs.existsSync(file))
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '附件文件不存在');
      reply.header('Content-Type', 'application/octet-stream');
      reply.header('Cache-Control', 'no-store');
      reply.header('Content-Length', String(fs.statSync(file).size));
      return reply.send(fs.createReadStream(file));
    },
  );

  // ---------- 消息与信封 ----------
  app.post(
    '/api/messages',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      const user = requireUser(req);
      const body = parseBody(createMessageRequestSchema, req.body);
      const senderDeviceId = requireDevice(user, req);
      if (body.senderDeviceId !== senderDeviceId) {
        throw new AppError(403, API_ERROR_CODES.DEVICE_MISMATCH, '发送设备与请求设备不一致');
      }
      const isSelf = body.toUserId === user.id;
      const peer = db
        .prepare('SELECT id, role FROM users WHERE id = ?')
        .get(body.toUserId) as { id: string; role: 'admin' | 'user' } | undefined;
      if (!peer) throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '收件用户不存在');
      if (!isSelf && user.role !== 'admin') {
        const perms = currentPermissions();
        if (peer.role === 'admin' && !perms.allowMemberAdminChat) {
          throw new AppError(403, API_ERROR_CODES.FORBIDDEN, '管理员已关闭普通成员私聊管理员权限');
        }
        if (peer.role !== 'admin' && !perms.allowMemberPrivateChat) {
          throw new AppError(403, API_ERROR_CODES.FORBIDDEN, '管理员已关闭普通成员互相私聊权限');
        }
      }
      const id = messageIdForSend(
        'direct',
        user.id,
        senderDeviceId,
        body.toUserId,
        body.clientMessageId,
      );
      // 确认权限后先查已落库消息：重试时设备、附件绑定和到期时间都可能已经变化。
      const existing = db
        .prepare(
          `SELECT * FROM messages WHERE id = ? AND sender_id = ?
           AND sender_device_id = ? AND recipient_id = ?`,
        )
        .get(id, user.id, senderDeviceId, body.toUserId) as MessageRow | undefined;
      if (existing) {
        if (existing.status === 'destroyed' || existing.status === 'recalled' || isMessageExpired(existing, nowMs())) {
          throw new AppError(409, API_ERROR_CODES.MESSAGE_GONE, '消息已过期、销毁或撤回');
        }
        reply.code(201);
        return { message: messageMeta(existing, user.id) };
      }
      const deviceIds = body.envelopes.map((e) => e.recipientDeviceId);
      // 收件设备必须齐全；阅后即焚不自同步，普通自同步允许跳过密钥耗尽的己方设备。
      const expected = db
        .prepare('SELECT id, user_id FROM devices WHERE user_id IN (?, ?) AND id <> ?')
        .all(user.id, body.toUserId, senderDeviceId) as { id: string; user_id: string }[];
      const supplied = new Set(deviceIds);
      if (supplied.size !== deviceIds.length) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '收件设备不能重复');
      }
      const hasKey = db.prepare('SELECT 1 FROM one_time_keys WHERE device_id=? AND claimed_at IS NULL LIMIT 1');
      const mismatch = expected.some((device) => {
        const included = supplied.delete(device.id);
        if (device.user_id === body.toUserId) return !included;
        if (body.burn.mode !== 'off') return included;
        return !included && !!hasKey.get(device.id);
      });
      if (mismatch || supplied.size > 0) {
        throw new AppError(409, API_ERROR_CODES.VALIDATION_ERROR, '设备列表已变化，请刷新后重试');
      }
      if (!isSelf && !expected.some((device) => device.user_id === body.toUserId)) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '至少需要一个收件人设备信封');
      }
      const replyToId = body.replyToId ?? null;
      if (replyToId) {
        const target = db
          .prepare(
            `SELECT 1 FROM messages WHERE id = ?
             AND ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))`,
          )
          .get(replyToId, user.id, body.toUserId, body.toUserId, user.id);
        if (!target) throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '被引用的消息不存在');
      }

      const burn = parseBody(burnPolicySchema, body.burn);
      const retention = parseBody(retentionPolicySchema, body.retention);

      const attIds = [...new Set(body.attachmentIds ?? [])];
      const createdMs = nowMs();
      let expiresAt: string | null = null;
      if (retention.mode === 'duration') {
        if (retention.seconds > RETENTION_MAX_DURATION_SECONDS) {
          throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '保留时长超过上限');
        }
        expiresAt = toIso(createdMs + retention.seconds * 1000);
      } else if (retention.mode === 'at') {
        const atMs = new Date(retention.at).getTime();
        if (!Number.isFinite(atMs) || atMs <= createdMs) {
          throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '指定过期时间必须晚于当前时间');
        }
        expiresAt = toIso(atMs);
      }

      const createdAt = toIso(createdMs);
      const insMsg = db.prepare(
        `INSERT INTO messages(
          id, sender_id, sender_device_id, recipient_id, reply_to_id, created_at, expires_at,
          retention_mode, retention_seconds, retention_at, burn_mode, burn_seconds, status
        ) VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'active')`,
      );
      const insEnv = db.prepare(
        'INSERT INTO message_envelopes(message_id, recipient_device_id, olm_type, ciphertext) VALUES (?, ?, ?, ?)',
      );
      const linkAtt = db.prepare(
        'INSERT INTO message_attachments(message_id, attachment_id) VALUES (?, ?)',
      );
      const tx = db.transaction(() => {
        insMsg.run(
          id,
          user.id,
          senderDeviceId,
          body.toUserId,
          replyToId,
          createdAt,
          expiresAt,
          retention.mode,
          retention.mode === 'duration' ? retention.seconds : null,
          retention.mode === 'at' ? retention.at : null,
          burn.mode,
          burn.mode === 'seconds' ? burn.seconds : null,
        );
        for (const e of body.envelopes) {
          insEnv.run(id, e.recipientDeviceId, e.olmType, e.ciphertext);
        }
        for (const aid of attIds) {
          bindAttachment(id, null, aid, user.id, createdMs);
          linkAtt.run(id, aid);
        }
      });
      tx();

      const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(id) as MessageRow;
      const meta = messageMeta(row, user.id, attIds.length > 0);
      const notifyData = {
        ...meta,
        recipientDeviceIds: deviceIds,
        silent: !!body.silent,
      };
      hub.sendToUser(body.toUserId, WS_EVENTS.MESSAGE_NEW, notifyData);
      if (!isSelf) {
        hub.sendToUser(user.id, WS_EVENTS.MESSAGE_NEW, notifyData);
        if (!body.silent) {
          push.notifyUsers([body.toUserId], user.id, {
            title: 'Seplex',
            body: '收到一条新的加密消息',
            url: `/#/chat?room=${encodeURIComponent(user.id)}`,
            tag: `dm:${user.id}`,
          });
        }
      }

      reply.code(201);
      return { message: meta };
    },
  );

  app.get('/api/conversations', async (req) => {
    const user = requireUser(req);
    sweepExpired();
    const rows = db
      .prepare(
        `SELECT * FROM messages WHERE sender_id = ? OR recipient_id = ? ORDER BY created_at DESC`,
      )
      .all(user.id, user.id) as MessageRow[];
    const byPeer = new Map<string, string>();
    for (const m of rows) {
      const peerId = m.sender_id === user.id ? m.recipient_id : m.sender_id;
      if (!byPeer.has(peerId)) byPeer.set(peerId, m.created_at);
    }
    const unreadStmt = db.prepare(
      `SELECT COUNT(*) FROM messages m
       WHERE m.sender_id = ? AND m.recipient_id = ? AND m.sender_id != m.recipient_id
         AND m.status IN ('active', 'viewed') AND m.burn_mode = 'off'
         AND NOT EXISTS (SELECT 1 FROM message_reads r WHERE r.message_id = m.id AND r.user_id = ?)`,
    );
    const prefStmt = db.prepare(
      'SELECT pinned_at, muted, manual_unread, archived FROM room_preferences WHERE user_id = ? AND room_key = ?',
    );
    const conversations: Array<{
      peer: {
        id: string;
        username: string;
        displayName: string | null;
        bio: string | null;
        role: 'admin' | 'user';
        avatarId: string | null;
      };
      lastMessageAt: string;
      unreadCount: number;
      pinnedAt: string | null;
      muted: boolean;
      manualUnread: boolean;
      archived: boolean;
    }> = [];
    for (const [peerId, lastMessageAt] of byPeer) {
      const u = db
        .prepare(
          'SELECT id, username, display_name AS displayName, bio, role, avatar_id AS avatarId FROM users WHERE id = ?',
        )
        .get(peerId) as
        | {
            id: string;
            username: string;
            displayName: string | null;
            bio: string | null;
            role: 'admin' | 'user';
            avatarId: string | null;
          }
        | undefined;
      if (!u) continue;
      const unreadCount = Number(unreadStmt.pluck().get(peerId, user.id, user.id) ?? 0);
      const pref = prefStmt.get(user.id, peerId) as
        | { pinned_at: string | null; muted: number; manual_unread: number; archived: number }
        | undefined;
      conversations.push({
        peer: {
          id: u.id,
          username: u.username,
          displayName: u.displayName ?? null,
          bio: u.bio ?? null,
          role: u.role,
          avatarId: u.avatarId ?? null,
        },
        lastMessageAt,
        unreadCount,
        pinnedAt: pref?.pinned_at ?? null,
        muted: pref?.muted === 1,
        manualUnread: pref?.manual_unread === 1,
        archived: pref?.archived === 1,
      });
    }
    conversations.sort((a, b) => {
      if (a.pinnedAt && !b.pinnedAt) return -1;
      if (!a.pinnedAt && b.pinnedAt) return 1;
      if (a.pinnedAt && b.pinnedAt && a.pinnedAt !== b.pinnedAt) {
        return a.pinnedAt < b.pinnedAt ? 1 : -1;
      }
      return a.lastMessageAt < b.lastMessageAt ? 1 : -1;
    });
    const selfPrefRow = prefStmt.get(user.id, user.id) as
      | { pinned_at: string | null; muted: number; manual_unread: number; archived: number }
      | undefined;
    const selfPreference = selfPrefRow
      ? {
          pinnedAt: selfPrefRow.pinned_at ?? null,
          muted: selfPrefRow.muted === 1,
          manualUnread: selfPrefRow.manual_unread === 1,
          archived: selfPrefRow.archived === 1,
        }
      : null;
    return { conversations, selfPreference };
  });

  app.get<{ Params: { peerId: string }; Querystring: { before?: string; limit?: string } }>(
    '/api/conversations/:peerId/messages',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req) => {
      const user = requireUser(req);
      const deviceId = requireDevice(user, req);
      sweepExpired();
      const { limit, before } = parseBody(historyQuerySchema, req.query);
      const beforeIso = before ? toIso(Date.parse(before)) : null;
      const params: unknown[] = [user.id, req.params.peerId, req.params.peerId, user.id];
      let sql = `SELECT * FROM messages
                 WHERE ((sender_id = ? AND recipient_id = ?) OR (sender_id = ? AND recipient_id = ?))`;
      if (beforeIso) {
        sql += ' AND created_at < ?';
        params.push(beforeIso);
      }
      sql += ' ORDER BY created_at DESC, rowid DESC LIMIT ?';
      params.push(limit);
      const rows = db.prepare(sql).all(...params) as MessageRow[];
      return {
        messages: rows.map((row) => {
          const direction: 'in' | 'out' = row.sender_id === user.id ? 'out' : 'in';
          const meta = messageMeta(row, user.id);
          let envelope: { olmType: 0 | 1; ciphertext: string } | null = null;
          if (
            row.burn_mode === 'off' &&
            row.status !== 'destroyed' &&
            row.status !== 'recalled' &&
            (direction === 'in' || row.sender_device_id !== deviceId)
          ) {
            const env = db
              .prepare(
                'SELECT olm_type, ciphertext FROM message_envelopes WHERE message_id = ? AND recipient_device_id = ?',
              )
              .get(row.id, deviceId) as { olm_type: 0 | 1; ciphertext: string } | undefined;
            if (env) envelope = { olmType: env.olm_type, ciphertext: env.ciphertext };
          }
          return {
            ...meta,
            recipientId: row.recipient_id,
            direction,
            envelope,
          };
        }),
      };
    },
  );

  app.post<{ Params: { peerId: string } }>(
    '/api/conversations/:peerId/read',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req) => {
      const user = requireUser(req);
      const { messageIds } = parseBody(markReadRequestSchema, req.body);
      const uniqueIds = [...new Set(messageIds)];
      const nowIso = toIso(nowMs());
      const selectMsg = db.prepare(
        `SELECT id, sender_id FROM messages
         WHERE id = ? AND sender_id = ? AND recipient_id = ? AND burn_mode = 'off' AND status IN ('active', 'viewed')`,
      );
      const insertRead = db.prepare(
        'INSERT OR IGNORE INTO message_reads(message_id, user_id, read_at) VALUES (?, ?, ?)',
      );
      const updatedItems: Array<{ id: string; messageId: string; readCount: number }> = [];
      db.transaction(() => {
        for (const mid of uniqueIds) {
          const row = selectMsg.get(mid, req.params.peerId, user.id) as
            | { id: string; sender_id: string }
            | undefined;
          if (!row) continue;
          const res = insertRead.run(row.id, user.id, nowIso);
          if (res.changes > 0) {
            const others = Number(privateReadCountStmt.pluck().get(row.id, row.sender_id) ?? 0);
            updatedItems.push({ id: row.id, messageId: row.id, readCount: 1 + others });
          }
        }
        db.prepare(
          'UPDATE room_preferences SET manual_unread = 0 WHERE user_id = ? AND room_key = ?',
        ).run(user.id, req.params.peerId);
      })();
      if (updatedItems.length > 0) {
        const payload = {
          peerId: req.params.peerId,
          readerId: user.id,
          items: updatedItems,
        };
        hub.sendToUser(req.params.peerId, WS_EVENTS.MESSAGE_READ, payload);
        hub.sendToUser(user.id, WS_EVENTS.MESSAGE_READ, payload);
      }
      return { items: updatedItems };
    },
  );

  const registerBurnAction = (action: 'prepare' | 'reveal') =>
    app.post<{ Params: { id: string } }>(
      `/api/messages/:id/${action}`,
      {
        config: {
          rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs },
        },
      },
      async (req) => {
        const user = requireUser(req);
        const deviceId = requireDevice(user, req);
        sweepExpired();
        const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
          MessageRow | undefined;
        if (!row) throw new AppError(409, 'MESSAGE_GONE', '消息已过期或不存在');
        if (row.recipient_id !== user.id) {
          throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
        }
        if (row.status === 'destroyed' || row.status === 'recalled') {
          throw new AppError(409, API_ERROR_CODES.MESSAGE_GONE, '消息已销毁或撤回');
        }
        const env = db
          .prepare(
            'SELECT olm_type, ciphertext FROM message_envelopes WHERE message_id = ? AND recipient_device_id = ?',
          )
          .get(row.id, deviceId) as { olm_type: 0 | 1; ciphertext: string } | undefined;
        if (row.burn_mode === 'off') {
          throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '非阅后即焚消息无需 reveal');
        }
        if (!env) {
          throw new AppError(403, API_ERROR_CODES.FORBIDDEN, '当前设备无该消息信封');
        }
        let revealedAt = row.revealed_at;
        if (action === 'reveal' && !revealedAt) {
          revealedAt = toIso(nowMs());
          db.prepare("UPDATE messages SET revealed_at = ?, status = 'viewed' WHERE id = ?").run(
            revealedAt,
            row.id,
          );
          const readInserted = db
            .prepare(
              'INSERT OR IGNORE INTO message_reads(message_id, user_id, read_at) VALUES (?, ?, ?)',
            )
            .run(row.id, user.id, revealedAt);
          hub.sendToUser(row.sender_id, WS_EVENTS.MESSAGE_REVEALED, {
            id: row.id,
            messageId: row.id,
            recipientId: row.recipient_id,
            revealedAt,
          });
          if (readInserted.changes > 0) {
            const others = Number(privateReadCountStmt.pluck().get(row.id, row.sender_id) ?? 0);
            const readPayload = {
              peerId: row.sender_id,
              readerId: user.id,
              items: [{ id: row.id, messageId: row.id, readCount: 1 + others }],
            };
            hub.sendToUser(row.sender_id, WS_EVENTS.MESSAGE_READ, readPayload);
            hub.sendToUser(user.id, WS_EVENTS.MESSAGE_READ, readPayload);
          }
        }
        const burn = rowToBurn(row);
        const destroyAt =
          revealedAt && burn.mode === 'seconds'
            ? toIso(new Date(revealedAt).getTime() + burn.seconds * 1000)
            : null;
        return {
          envelope: { olmType: env.olm_type, ciphertext: env.ciphertext },
          revealedAt,
          burn,
          destroyAt,
        };
      },
    );

  registerBurnAction('prepare');
  registerBurnAction('reveal');

  app.post<{ Params: { id: string } }>(
    '/api/messages/:id/destroy',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      const user = requireUser(req);
      const deviceId = requireDevice(user, req);
      sweepExpired();
      const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
        MessageRow | undefined;
      if (!row || row.recipient_id !== user.id) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
      }
      if (row.burn_mode === 'off') {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '非阅后即焚消息不支持 destroy');
      }
      if (row.status === 'destroyed') {
        reply.code(204).send();
        return;
      }
      if (row.status === 'recalled') {
        throw new AppError(409, API_ERROR_CODES.MESSAGE_GONE, '消息已撤回');
      }
      if (
        !db
          .prepare('SELECT 1 FROM message_envelopes WHERE message_id=? AND recipient_device_id=?')
          .get(row.id, deviceId)
      ) {
        throw new AppError(403, 'FORBIDDEN', '当前设备无该消息信封');
      }
      const destroyedAt = toIso(nowMs());
      const tx = db.transaction(() => {
        deleteAttachmentsForMessage(row.id);
        db.prepare('DELETE FROM message_envelopes WHERE message_id = ?').run(row.id);
        db.prepare('DELETE FROM pinned_messages WHERE message_id = ?').run(row.id);
        db.prepare("UPDATE messages SET status = 'destroyed', destroyed_at = ? WHERE id = ?").run(
          destroyedAt,
          row.id,
        );
      });
      tx();
      const payload = { id: row.id, messageId: row.id, destroyedAt };
      hub.sendToUser(row.sender_id, WS_EVENTS.MESSAGE_DESTROYED, payload);
      hub.sendToUser(row.recipient_id, WS_EVENTS.MESSAGE_DESTROYED, payload);
      reply.code(204).send();
    },
  );

  app.delete<{ Params: { id: string } }>(
    '/api/messages/:id',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req, reply) => {
      const user = requireUser(req);
      sweepExpired();
      const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
        MessageRow | undefined;
      if (!row || row.sender_id !== user.id) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
      }
      if (row.status === 'recalled') {
        reply.code(204).send();
        return;
      }
      const recalledAt = toIso(nowMs());
      const tx = db.transaction(() => {
        deleteAttachmentsForMessage(row.id);
        db.prepare('DELETE FROM message_envelopes WHERE message_id = ?').run(row.id);
        db.prepare('DELETE FROM pinned_messages WHERE message_id = ?').run(row.id);
        db.prepare("UPDATE messages SET status = 'recalled', recalled_at = ? WHERE id = ?").run(
          recalledAt,
          row.id,
        );
      });
      tx();
      const payload = { id: row.id, messageId: row.id, recalledAt };
      hub.sendToUser(row.sender_id, WS_EVENTS.MESSAGE_RECALLED, payload);
      hub.sendToUser(row.recipient_id, WS_EVENTS.MESSAGE_RECALLED, payload);
      reply.code(204).send();
    },
  );

  app.patch<{ Params: { id: string } }>(
    '/api/messages/:id',
    {
      config: { rateLimit: { max: config.rateLimitGeneral, timeWindow: config.rateLimitWindowMs } },
    },
    async (req) => {
      const user = requireUser(req);
      const senderDeviceId = requireDevice(user, req);
      sweepExpired();
      const body = parseBody(editMessageRequestSchema, req.body);
      if (body.senderDeviceId !== senderDeviceId) {
        throw new AppError(403, API_ERROR_CODES.DEVICE_MISMATCH, '发送设备与请求设备不一致');
      }
      const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
        | MessageRow
        | undefined;
      if (!row || row.sender_id !== user.id) {
        throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
      }
      if (row.burn_mode !== 'off') {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '阅后即焚消息不支持编辑');
      }
      if (row.status !== 'active') {
        throw new AppError(409, API_ERROR_CODES.MESSAGE_GONE, '消息已销毁或撤回');
      }
      const isSelfEdit = row.sender_id === row.recipient_id;
      if (!isSelfEdit && body.envelopes.length === 0) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '至少需要一个收件设备信封');
      }
      const deviceIds = body.envelopes.map((e) => e.recipientDeviceId);
      if (new Set(deviceIds).size !== deviceIds.length) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '收件设备不能重复');
      }
      let peerEnvelopeCount = 0;
      for (const did of deviceIds) {
        if (did === senderDeviceId) {
          throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '不能为当前发送设备重复封装信封');
        }
        const devRow = db.prepare('SELECT user_id FROM devices WHERE id = ?').get(did) as
          | { user_id: string }
          | undefined;
        if (!devRow || (devRow.user_id !== row.recipient_id && devRow.user_id !== user.id)) {
          throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '存在不属于收件人或本账号的设备');
        }
        if (devRow.user_id === row.recipient_id) peerEnvelopeCount++;
      }
      if (!isSelfEdit && peerEnvelopeCount === 0) {
        throw new AppError(400, API_ERROR_CODES.VALIDATION_ERROR, '至少需要一个收件人设备信封');
      }
      const editedAt = toIso(nowMs());
      const nextCount = row.edit_count + 1;
      const editId = crypto.randomUUID();
      db.transaction(() => {
        const oldEnvelopes = db
          .prepare(
            'SELECT recipient_device_id, olm_type, ciphertext FROM message_envelopes WHERE message_id = ?',
          )
          .all(row.id) as Array<{
          recipient_device_id: string;
          olm_type: 0 | 1;
          ciphertext: string;
        }>;
        db.prepare(
          'INSERT INTO message_edits(id, message_id, version, edited_at) VALUES (?, ?, ?, ?)',
        ).run(editId, row.id, nextCount, editedAt);
        const insEditEnv = db.prepare(
          'INSERT INTO message_edit_envelopes(edit_id, recipient_device_id, olm_type, ciphertext) VALUES (?, ?, ?, ?)',
        );
        for (const e of oldEnvelopes) {
          insEditEnv.run(editId, e.recipient_device_id, e.olm_type, e.ciphertext);
        }
        db.prepare('DELETE FROM message_envelopes WHERE message_id = ?').run(row.id);
        const insEnv = db.prepare(
          'INSERT INTO message_envelopes(message_id, recipient_device_id, olm_type, ciphertext) VALUES (?, ?, ?, ?)',
        );
        for (const e of body.envelopes) {
          insEnv.run(row.id, e.recipientDeviceId, e.olmType, e.ciphertext);
        }
        db.prepare('UPDATE messages SET edited_at = ?, edit_count = ? WHERE id = ?').run(
          editedAt,
          nextCount,
          row.id,
        );
      })();
      const updatedRow = db.prepare('SELECT * FROM messages WHERE id = ?').get(row.id) as MessageRow;
      const eventPayload = {
        id: row.id,
        messageId: row.id,
        senderId: row.sender_id,
        recipientId: row.recipient_id,
        editedAt,
        editCount: nextCount,
      };
      hub.sendToUser(row.sender_id, WS_EVENTS.MESSAGE_EDITED, eventPayload);
      hub.sendToUser(row.recipient_id, WS_EVENTS.MESSAGE_EDITED, eventPayload);
      return { message: messageMeta(updatedRow, user.id) };
    },
  );

  app.get<{ Params: { id: string } }>('/api/messages/:id/edits', async (req) => {
    const admin = requireAdmin(req);
    const deviceId = requireDevice(admin, req);
    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
      | MessageRow
      | undefined;
    if (!row || (row.sender_id !== admin.id && row.recipient_id !== admin.id)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
    }
    const edits = db
      .prepare('SELECT id, version, edited_at FROM message_edits WHERE message_id = ? ORDER BY version ASC')
      .all(row.id) as Array<{ id: string; version: number; edited_at: string }>;
    const envStmt = db.prepare(
      'SELECT olm_type, ciphertext FROM message_edit_envelopes WHERE edit_id = ? AND recipient_device_id = ?',
    );
    const items: PrivateMessageEditItem[] = edits.map((e) => {
      const env = envStmt.get(e.id, deviceId) as { olm_type: 0 | 1; ciphertext: string } | undefined;
      return {
        id: e.id,
        version: e.version,
        editedAt: e.edited_at,
        envelope: env ? { olmType: env.olm_type, ciphertext: env.ciphertext } : null,
      };
    });
    return { edits: items };
  });

  app.post<{ Params: { id: string } }>('/api/messages/:id/reactions', async (req) => {
    const user = requireUser(req);
    sweepExpired();
    const { emoji } = parseBody(toggleReactionRequestSchema, req.body);
    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
      | MessageRow
      | undefined;
    if (!row || (row.sender_id !== user.id && row.recipient_id !== user.id)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
    }
    if (row.status === 'recalled' || row.status === 'destroyed') {
      throw new AppError(409, API_ERROR_CODES.MESSAGE_GONE, '消息已销毁或撤回');
    }
    const exists = db
      .prepare('SELECT 1 FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?')
      .get(row.id, user.id, emoji);
    let active = false;
    if (exists) {
      db.prepare(
        'DELETE FROM message_reactions WHERE message_id = ? AND user_id = ? AND emoji = ?',
      ).run(row.id, user.id, emoji);
    } else {
      db.prepare(
        'INSERT INTO message_reactions(message_id, user_id, emoji, created_at) VALUES (?, ?, ?, ?)',
      ).run(row.id, user.id, emoji, toIso(nowMs()));
      active = true;
    }
    const peerId = row.sender_id === user.id ? row.recipient_id : row.sender_id;
    const payload = {
      id: row.id,
      messageId: row.id,
      peerId,
      userId: user.id,
      emoji,
      active,
    };
    hub.sendToUser(row.sender_id, WS_EVENTS.MESSAGE_REACTION, payload);
    hub.sendToUser(row.recipient_id, WS_EVENTS.MESSAGE_REACTION, payload);
    return { reactions: readPrivateReactions(row.id, user.id), active };
  });

  app.get<{ Params: { id: string } }>('/api/messages/:id/reactions', async (req) => {
    const user = requireUser(req);
    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
      | MessageRow
      | undefined;
    if (!row || (row.sender_id !== user.id && row.recipient_id !== user.id)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
    }
    const rows = db
      .prepare(
        `SELECT r.emoji, u.id AS userId, u.username, u.display_name AS displayName, u.avatar_id AS avatarId
         FROM message_reactions r JOIN users u ON u.id = r.user_id
         WHERE r.message_id = ? ORDER BY r.created_at ASC`,
      )
      .all(row.id) as Array<{ emoji: string } & ReactionDetailUser>;
    const byEmoji = new Map<string, ReactionDetailUser[]>();
    for (const r of rows) {
      const list = byEmoji.get(r.emoji) ?? [];
      list.push({
        userId: r.userId,
        username: r.username,
        displayName: r.displayName ?? null,
        avatarId: r.avatarId ?? null,
      });
      byEmoji.set(r.emoji, list);
    }
    const reactions: ReactionDetailItem[] = [...byEmoji.entries()].map(([emoji, users]) => ({
      emoji,
      users,
    }));
    return { reactions };
  });

  // ---------- 私聊 / 收藏夹置顶消息 ----------
  const dmPinRoomKey = (a: string, b: string) =>
    a === b ? 'saved:' + a : 'dm:' + [a, b].sort().join(':');
  const listDmPins = (a: string, b: string): PinnedMessageInfo[] =>
    db
      .prepare(
        `SELECT message_id AS messageId, pinned_by AS pinnedBy, pinned_at AS pinnedAt
         FROM pinned_messages WHERE room_key = ? ORDER BY pinned_at DESC`,
      )
      .all(dmPinRoomKey(a, b)) as PinnedMessageInfo[];

  app.get<{ Params: { peerId: string } }>('/api/conversations/:peerId/pins', async (req) => {
    const user = requireUser(req);
    return { pins: listDmPins(user.id, req.params.peerId) };
  });

  app.post<{ Params: { id: string } }>('/api/messages/:id/pin', async (req) => {
    const user = requireUser(req);
    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
      | MessageRow
      | undefined;
    if (!row || (row.sender_id !== user.id && row.recipient_id !== user.id)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
    }
    if (row.status === 'recalled' || row.status === 'destroyed') {
      throw new AppError(409, API_ERROR_CODES.MESSAGE_GONE, '消息已销毁或撤回');
    }
    const rk = dmPinRoomKey(row.sender_id, row.recipient_id);
    const pinnedAt = toIso(nowMs());
    db.prepare(
      'INSERT OR REPLACE INTO pinned_messages(room_key, message_id, pinned_by, pinned_at) VALUES (?, ?, ?, ?)',
    ).run(rk, row.id, user.id, pinnedAt);
    const ev = { roomKey: rk, messageId: row.id, pinned: true, pinnedBy: user.id, pinnedAt };
    hub.sendToUser(row.sender_id, WS_EVENTS.PIN_UPDATED, ev);
    if (row.recipient_id !== row.sender_id) hub.sendToUser(row.recipient_id, WS_EVENTS.PIN_UPDATED, ev);
    return { pins: listDmPins(row.sender_id, row.recipient_id) };
  });

  app.delete<{ Params: { id: string } }>('/api/messages/:id/pin', async (req) => {
    const user = requireUser(req);
    const row = db.prepare('SELECT * FROM messages WHERE id = ?').get(req.params.id) as
      | MessageRow
      | undefined;
    if (!row || (row.sender_id !== user.id && row.recipient_id !== user.id)) {
      throw new AppError(404, API_ERROR_CODES.NOT_FOUND, '消息不存在');
    }
    const rk = dmPinRoomKey(row.sender_id, row.recipient_id);
    db.prepare('DELETE FROM pinned_messages WHERE room_key = ? AND message_id = ?').run(rk, row.id);
    const ev = { roomKey: rk, messageId: row.id, pinned: false, pinnedBy: user.id, pinnedAt: null };
    hub.sendToUser(row.sender_id, WS_EVENTS.PIN_UPDATED, ev);
    if (row.recipient_id !== row.sender_id) hub.sendToUser(row.recipient_id, WS_EVENTS.PIN_UPDATED, ev);
    return { pins: listDmPins(row.sender_id, row.recipient_id) };
  });

  // ---------- 静态资源（最后注册，避免吞掉 /api 与 /ws） ----------
  if (config.webDir && fs.existsSync(config.webDir)) {
    await app.register(fastifyStatic, {
      root: config.webDir,
      serve: false,
      cacheControl: false,
      setHeaders: (res, filePath) => {
        if (!/[-.][a-zA-Z0-9_-]{6,}\.[^./]+$/.test(path.basename(filePath))) {
          res.header('Cache-Control', 'no-cache');
        } else {
          res.header('Cache-Control', 'public, max-age=31536000, immutable');
        }
      },
    });
    app.get('*', async (req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
        return reply.code(404).send(errorPayload(API_ERROR_CODES.NOT_FOUND, '接口不存在'));
      }
      const staticRoot = config.webDir as string;
      let pathname = '/';
      try {
        pathname = decodeURIComponent(new URL(req.url, 'http://localhost').pathname);
      } catch {
        pathname = '/';
      }
      const candidate = path.resolve(staticRoot, `.${pathname}`);
      if (
        candidate.startsWith(path.resolve(staticRoot) + path.sep) &&
        fs.existsSync(candidate) &&
        fs.statSync(candidate).isFile()
      ) {
        return reply.sendFile(path.relative(staticRoot, candidate).split(path.sep).join('/'));
      }
      reply.header('Cache-Control', 'no-cache');
      reply.type('text/html; charset=utf-8');
      return reply.send(fs.createReadStream(path.join(staticRoot, 'index.html')));
    });
  } else {
    app.get('*', async (req, reply) => {
      if (req.url.startsWith('/api') || req.url.startsWith('/ws')) {
        return reply.code(404).send(errorPayload(API_ERROR_CODES.NOT_FOUND, '接口不存在'));
      }
      return reply.code(404).send(errorPayload(API_ERROR_CODES.NOT_FOUND, '页面不存在'));
    });
  }

  const enableSweep = options.enableSweep ?? true;
  let sweepTimer: NodeJS.Timeout | null = null;
  if (enableSweep && config.expirySweepMs > 0) {
    sweepTimer = setInterval(() => {
      try {
        sweepExpired();
      } catch {
        (options.logStream ?? process.stderr).write('{"errorCategory":"SWEEP_FAILED"}\n');
      }
    }, config.expirySweepMs);
    sweepTimer.unref();
  }

  app.addHook('preClose', async () => {
    if (sweepTimer) clearInterval(sweepTimer);
    hub.close();
  });
  app.addHook('onClose', async () => {
    db.close();
  });

  sweepExpired();

  await app.ready();
  return app;
}

const isMain = process.argv[1] ? import.meta.url === pathToFileURL(process.argv[1]).href : false;
if (isMain) {
  const app = await buildApp();
  const cfg = defaultConfig();
  try {
    await app.listen({ host: cfg.host, port: cfg.port });
  } catch (err) {
    process.stderr.write(
      JSON.stringify({ errorCategory: err instanceof Error ? err.name : 'STARTUP_FAILED' }) + '\n',
    );
    process.exit(1);
  }
}
