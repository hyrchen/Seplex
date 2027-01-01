import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type Db = Database.Database;

export function openDatabase(dataDir: string): Db {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dataDir, 'blobs'), { recursive: true, mode: 0o700 });
  const db = new Database(path.join(dataDir, 'seplex.db'));
  db.pragma('journal_mode = WAL');
  db.pragma('foreign_keys = ON');
  migrate(db);
  return db;
}

const MIGRATIONS: Array<{ version: number; sql: string }> = [
  {
    version: 1,
    sql: `
      CREATE TABLE IF NOT EXISTS meta (
        key TEXT PRIMARY KEY,
        value TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS users (
        id TEXT PRIMARY KEY,
        username TEXT NOT NULL UNIQUE,
        password_hash TEXT NOT NULL,
        role TEXT NOT NULL CHECK(role IN ('admin','user')),
        created_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS sessions (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        token_hash TEXT NOT NULL UNIQUE,
        created_at TEXT NOT NULL,
        expires_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_sessions_expires ON sessions(expires_at);
      CREATE TABLE IF NOT EXISTS invites (
        id TEXT PRIMARY KEY,
        code TEXT NOT NULL UNIQUE,
        created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
        expires_at TEXT NOT NULL,
        used_at TEXT,
        used_by TEXT,
        created_at TEXT NOT NULL,
        revoked_at TEXT
      );
      CREATE TABLE IF NOT EXISTS devices (
        id TEXT PRIMARY KEY,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        name TEXT NOT NULL,
        identity_key TEXT NOT NULL,
        created_at TEXT NOT NULL,
        last_seen_at TEXT NOT NULL
      );
      CREATE INDEX IF NOT EXISTS idx_devices_user ON devices(user_id);
      CREATE TABLE IF NOT EXISTS one_time_keys (
        device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        key_id TEXT NOT NULL,
        key TEXT NOT NULL,
        claimed_at TEXT,
        claimed_by_device TEXT,
        PRIMARY KEY (device_id, key_id)
      );
      CREATE INDEX IF NOT EXISTS idx_otpk_unclaimed ON one_time_keys(device_id, claimed_at);
      CREATE TABLE IF NOT EXISTS messages (
        id TEXT PRIMARY KEY,
        sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sender_device_id TEXT NOT NULL,
        recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        retention_mode TEXT NOT NULL,
        retention_seconds INTEGER,
        retention_at TEXT,
        burn_mode TEXT NOT NULL,
        burn_seconds INTEGER,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','viewed','destroyed','recalled')),
        revealed_at TEXT,
        destroyed_at TEXT,
        recalled_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_messages_pair ON messages(sender_id, recipient_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_messages_expires ON messages(expires_at);
      CREATE TABLE IF NOT EXISTS message_envelopes (
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        recipient_device_id TEXT NOT NULL,
        olm_type INTEGER NOT NULL CHECK(olm_type IN (0,1)),
        ciphertext TEXT NOT NULL,
        PRIMARY KEY (message_id, recipient_device_id)
      );
      CREATE TABLE IF NOT EXISTS attachments (
        id TEXT PRIMARY KEY,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        size INTEGER NOT NULL,
        created_at TEXT NOT NULL,
        message_id TEXT NULL REFERENCES messages(id) ON DELETE SET NULL
      );
      CREATE INDEX IF NOT EXISTS idx_attachments_message ON attachments(message_id);
      CREATE TABLE IF NOT EXISTS message_attachments (
        message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
        attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
        PRIMARY KEY (message_id, attachment_id)
      );
    `,
  },
  {
    version: 2,
    sql: `
      CREATE TABLE IF NOT EXISTS groups (
        id TEXT PRIMARY KEY,
        name TEXT NOT NULL,
        owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        created_at TEXT NOT NULL,
        updated_at TEXT NOT NULL
      );
      CREATE TABLE IF NOT EXISTS group_members (
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        role TEXT NOT NULL CHECK(role IN ('owner','member')),
        joined_at TEXT NOT NULL,
        PRIMARY KEY (group_id, user_id)
      );
      CREATE INDEX IF NOT EXISTS idx_group_members_user ON group_members(user_id);
      CREATE TABLE IF NOT EXISTS group_session_keys (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        session_id TEXT NOT NULL,
        sender_device_id TEXT NOT NULL,
        recipient_device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
        olm_type INTEGER NOT NULL CHECK(olm_type IN (0,1)),
        ciphertext TEXT NOT NULL,
        created_at TEXT NOT NULL,
        UNIQUE (group_id, session_id, sender_device_id, recipient_device_id)
      );
      CREATE INDEX IF NOT EXISTS idx_group_session_keys_recipient
        ON group_session_keys(group_id, recipient_device_id);
      CREATE TABLE IF NOT EXISTS group_messages (
        id TEXT PRIMARY KEY,
        group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
        sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        sender_device_id TEXT NOT NULL,
        session_id TEXT NOT NULL,
        ciphertext TEXT,
        created_at TEXT NOT NULL,
        expires_at TEXT,
        retention_mode TEXT NOT NULL,
        retention_seconds INTEGER,
        retention_at TEXT,
        burn_mode TEXT NOT NULL,
        burn_seconds INTEGER,
        status TEXT NOT NULL DEFAULT 'active' CHECK(status IN ('active','viewed','destroyed','recalled')),
        revealed_at TEXT,
        destroyed_at TEXT,
        recalled_at TEXT
      );
      CREATE INDEX IF NOT EXISTS idx_group_messages_group ON group_messages(group_id, created_at);
      CREATE INDEX IF NOT EXISTS idx_group_messages_expires ON group_messages(expires_at);
      CREATE INDEX idx_group_messages_revealed ON group_messages(revealed_at) WHERE revealed_at IS NOT NULL;
      CREATE TABLE IF NOT EXISTS group_message_attachments (
        group_message_id TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
        attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
        PRIMARY KEY (group_message_id, attachment_id)
      );
      ALTER TABLE attachments ADD COLUMN group_message_id TEXT NULL REFERENCES group_messages(id) ON DELETE SET NULL;
      CREATE INDEX IF NOT EXISTS idx_attachments_group_message ON attachments(group_message_id);
    `,
  },
  {
    version: 3,
    sql: `
      ALTER TABLE invites ADD COLUMN max_uses INTEGER NOT NULL DEFAULT 1 CHECK(max_uses > 0);
      ALTER TABLE invites ADD COLUMN used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count BETWEEN 0 AND max_uses);
      UPDATE invites SET used_count = 1 WHERE used_at IS NOT NULL OR used_by IS NOT NULL;
    `,
  },
  {
    version: 4,
    sql: `
      CREATE TABLE group_message_views (
        message_id TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
        user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
        revealed_at TEXT,
        destroyed_at TEXT,
        PRIMARY KEY (message_id, user_id)
      );
      CREATE INDEX idx_group_views_pending ON group_message_views(revealed_at)
        WHERE destroyed_at IS NULL AND revealed_at IS NOT NULL;
      -- 旧版本只记录了全群首次查看时间，沿用已有截止时间，避免重置已开始的倒计时。
      INSERT INTO group_message_views(message_id,user_id,revealed_at,destroyed_at)
        SELECT m.id,gm.user_id,m.revealed_at,m.destroyed_at FROM group_messages m
        JOIN group_members gm ON gm.group_id=m.group_id AND gm.joined_at<=m.created_at
        WHERE m.burn_mode!='off';
      UPDATE group_messages SET status='active',revealed_at=NULL
        WHERE burn_mode!='off' AND status='viewed';
    `,
  },
];

function migrate(db: Db): void {
  const current = db.pragma('user_version', { simple: true }) as number;
  for (const m of MIGRATIONS) {
    if (m.version > current) {
      const tx = db.transaction(() => {
        db.exec(m.sql);
        db.pragma(`user_version = ${m.version}`);
      });
      tx();
    }
  }
}

export interface MessageRow {
  id: string;
  sender_id: string;
  sender_device_id: string;
  recipient_id: string;
  created_at: string;
  expires_at: string | null;
  retention_mode: string;
  retention_seconds: number | null;
  retention_at: string | null;
  burn_mode: string;
  burn_seconds: number | null;
  status: 'active' | 'viewed' | 'destroyed' | 'recalled';
  revealed_at: string | null;
  destroyed_at: string | null;
  recalled_at: string | null;
}

export interface GroupMessageRow {
  id: string;
  group_id: string;
  sender_id: string;
  sender_device_id: string;
  session_id: string;
  ciphertext: string | null;
  created_at: string;
  expires_at: string | null;
  retention_mode: string;
  retention_seconds: number | null;
  retention_at: string | null;
  burn_mode: string;
  burn_seconds: number | null;
  status: 'active' | 'viewed' | 'destroyed' | 'recalled';
  revealed_at: string | null;
  destroyed_at: string | null;
  recalled_at: string | null;
}
