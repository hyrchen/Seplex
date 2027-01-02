import Database from 'better-sqlite3';
import fs from 'node:fs';
import path from 'node:path';

export type Db = Database.Database;

const SCHEMA_SQL = `
  CREATE TABLE meta (
    key TEXT PRIMARY KEY,
    value TEXT NOT NULL
  );
  CREATE TABLE users (
    id TEXT PRIMARY KEY,
    username TEXT NOT NULL UNIQUE,
    display_name TEXT NULL,
    bio TEXT NULL,
    password_hash TEXT NOT NULL,
    role TEXT NOT NULL CHECK(role IN ('admin','user')),
    avatar_id TEXT NULL,
    created_at TEXT NOT NULL
  );
  CREATE TABLE sessions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    token_hash TEXT NOT NULL UNIQUE,
    created_at TEXT NOT NULL,
    expires_at TEXT NOT NULL
  );
  CREATE INDEX idx_sessions_expires ON sessions(expires_at);
  CREATE TABLE invites (
    id TEXT PRIMARY KEY,
    code TEXT NOT NULL UNIQUE,
    note TEXT NULL,
    created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
    expires_at TEXT NOT NULL,
    used_at TEXT,
    used_by TEXT,
    created_at TEXT NOT NULL,
    revoked_at TEXT,
    max_uses INTEGER NOT NULL DEFAULT 1 CHECK(max_uses > 0),
    used_count INTEGER NOT NULL DEFAULT 0 CHECK(used_count BETWEEN 0 AND max_uses)
  );
  CREATE TABLE invite_usages (
    id TEXT PRIMARY KEY,
    invite_id TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
    user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
    used_at TEXT NOT NULL
  );
  CREATE INDEX idx_invite_usages_invite ON invite_usages(invite_id, used_at DESC);
  CREATE TABLE devices (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    identity_key TEXT NOT NULL,
    created_at TEXT NOT NULL,
    last_seen_at TEXT NOT NULL
  );
  CREATE INDEX idx_devices_user ON devices(user_id);
  CREATE TABLE one_time_keys (
    device_id TEXT NOT NULL REFERENCES devices(id) ON DELETE CASCADE,
    key_id TEXT NOT NULL,
    key TEXT NOT NULL,
    claimed_at TEXT,
    claimed_by_device TEXT,
    PRIMARY KEY (device_id, key_id)
  );
  CREATE INDEX idx_otpk_unclaimed ON one_time_keys(device_id, claimed_at);
  CREATE TABLE messages (
    id TEXT PRIMARY KEY,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_device_id TEXT NOT NULL,
    recipient_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    reply_to_id TEXT NULL REFERENCES messages(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    edited_at TEXT NULL,
    edit_count INTEGER NOT NULL DEFAULT 0,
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
  CREATE INDEX idx_messages_pair ON messages(sender_id, recipient_id, created_at);
  CREATE INDEX idx_messages_expires ON messages(expires_at);
  CREATE INDEX idx_messages_reply_to ON messages(reply_to_id) WHERE reply_to_id IS NOT NULL;
  CREATE TABLE message_envelopes (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    recipient_device_id TEXT NOT NULL,
    olm_type INTEGER NOT NULL CHECK(olm_type IN (0,1)),
    ciphertext TEXT NOT NULL,
    PRIMARY KEY (message_id, recipient_device_id)
  );
  CREATE TABLE message_reads (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE INDEX idx_message_reads_user ON message_reads(user_id);
  CREATE TABLE message_reactions (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  );
  CREATE INDEX idx_message_reactions_msg ON message_reactions(message_id);
  CREATE TABLE message_edits (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    edited_at TEXT NOT NULL,
    UNIQUE (message_id, version)
  );
  CREATE TABLE message_edit_envelopes (
    edit_id TEXT NOT NULL REFERENCES message_edits(id) ON DELETE CASCADE,
    recipient_device_id TEXT NOT NULL,
    olm_type INTEGER NOT NULL CHECK(olm_type IN (0,1)),
    ciphertext TEXT NOT NULL,
    PRIMARY KEY (edit_id, recipient_device_id)
  );
  CREATE TABLE groups (
    id TEXT PRIMARY KEY,
    name TEXT NOT NULL,
    description TEXT NULL,
    announcement TEXT NULL,
    announcement_updated_at TEXT NULL,
    announcement_updated_by TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    avatar_id TEXT NULL,
    auto_clear_days INTEGER NULL CHECK(auto_clear_days IS NULL OR auto_clear_days BETWEEN 1 AND 3650),
    mute_all INTEGER NOT NULL DEFAULT 0,
    allow_member_mention_all INTEGER NOT NULL DEFAULT 1,
    allow_member_edit_name INTEGER NOT NULL DEFAULT 0,
    allow_member_edit_description INTEGER NOT NULL DEFAULT 0,
    invite_code TEXT NULL UNIQUE,
    created_at TEXT NOT NULL,
    updated_at TEXT NOT NULL
  );
  CREATE TABLE group_members (
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    role TEXT NOT NULL CHECK(role IN ('owner','admin','member')),
    muted_until TEXT NULL,
    joined_at TEXT NOT NULL,
    PRIMARY KEY (group_id, user_id)
  );
  CREATE INDEX idx_group_members_user ON group_members(user_id);
  CREATE TABLE group_session_keys (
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
  CREATE INDEX idx_group_session_keys_recipient
    ON group_session_keys(group_id, recipient_device_id);
  CREATE TABLE group_messages (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    sender_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    sender_device_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    ciphertext TEXT,
    reply_to_id TEXT NULL REFERENCES group_messages(id) ON DELETE SET NULL,
    created_at TEXT NOT NULL,
    edited_at TEXT NULL,
    edit_count INTEGER NOT NULL DEFAULT 0,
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
  CREATE INDEX idx_group_messages_group ON group_messages(group_id, created_at);
  CREATE INDEX idx_group_messages_expires ON group_messages(expires_at);
  CREATE INDEX idx_group_messages_revealed ON group_messages(revealed_at) WHERE revealed_at IS NOT NULL;
  CREATE INDEX idx_group_messages_reply_to ON group_messages(reply_to_id) WHERE reply_to_id IS NOT NULL;
  CREATE TABLE group_message_views (
    message_id TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    revealed_at TEXT,
    destroyed_at TEXT,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE INDEX idx_group_views_pending ON group_message_views(revealed_at)
    WHERE destroyed_at IS NULL AND revealed_at IS NOT NULL;
  CREATE TABLE group_message_reads (
    message_id TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    read_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id)
  );
  CREATE INDEX idx_group_message_reads_user ON group_message_reads(user_id);
  CREATE TABLE group_message_reactions (
    message_id TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    emoji TEXT NOT NULL,
    created_at TEXT NOT NULL,
    PRIMARY KEY (message_id, user_id, emoji)
  );
  CREATE INDEX idx_group_message_reactions_msg ON group_message_reactions(message_id);
  CREATE TABLE group_message_edits (
    id TEXT PRIMARY KEY,
    message_id TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
    version INTEGER NOT NULL,
    sender_device_id TEXT NOT NULL,
    session_id TEXT NOT NULL,
    ciphertext TEXT NOT NULL,
    edited_at TEXT NOT NULL,
    UNIQUE (message_id, version)
  );
  CREATE INDEX idx_group_message_edits_msg ON group_message_edits(message_id, version);
  CREATE TABLE attachments (
    id TEXT PRIMARY KEY,
    owner_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    size INTEGER NOT NULL,
    created_at TEXT NOT NULL,
    message_id TEXT NULL REFERENCES messages(id) ON DELETE SET NULL,
    group_message_id TEXT NULL REFERENCES group_messages(id) ON DELETE SET NULL
  );
  CREATE INDEX idx_attachments_message ON attachments(message_id);
  CREATE INDEX idx_attachments_group_message ON attachments(group_message_id);
  CREATE TABLE message_attachments (
    message_id TEXT NOT NULL REFERENCES messages(id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    PRIMARY KEY (message_id, attachment_id)
  );
  CREATE TABLE group_message_attachments (
    group_message_id TEXT NOT NULL REFERENCES group_messages(id) ON DELETE CASCADE,
    attachment_id TEXT NOT NULL REFERENCES attachments(id) ON DELETE CASCADE,
    PRIMARY KEY (group_message_id, attachment_id)
  );
  CREATE TABLE room_preferences (
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    room_key TEXT NOT NULL,
    pinned_at TEXT NULL,
    muted INTEGER NOT NULL DEFAULT 0,
    manual_unread INTEGER NOT NULL DEFAULT 0,
    archived INTEGER NOT NULL DEFAULT 0,
    PRIMARY KEY (user_id, room_key)
  );
  CREATE TABLE chat_folders (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    name TEXT NOT NULL,
    room_keys TEXT NOT NULL DEFAULT '[]',
    sort_order INTEGER NOT NULL DEFAULT 0,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_chat_folders_user ON chat_folders(user_id, sort_order);
  CREATE TABLE pinned_messages (
    room_key TEXT NOT NULL,
    message_id TEXT NOT NULL,
    pinned_by TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    pinned_at TEXT NOT NULL,
    PRIMARY KEY (room_key, message_id)
  );
  CREATE INDEX idx_pinned_messages_room ON pinned_messages(room_key, pinned_at DESC);
  CREATE TABLE group_events (
    id TEXT PRIMARY KEY,
    group_id TEXT NOT NULL REFERENCES groups(id) ON DELETE CASCADE,
    actor_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    event_type TEXT NOT NULL,
    detail_json TEXT NOT NULL DEFAULT '{}',
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_group_events_group ON group_events(group_id, created_at);
  CREATE TABLE push_subscriptions (
    id TEXT PRIMARY KEY,
    user_id TEXT NOT NULL REFERENCES users(id) ON DELETE CASCADE,
    device_id TEXT NULL REFERENCES devices(id) ON DELETE CASCADE,
    endpoint TEXT NOT NULL UNIQUE,
    p256dh TEXT NOT NULL,
    auth TEXT NOT NULL,
    created_at TEXT NOT NULL
  );
  CREATE INDEX idx_push_subs_user ON push_subscriptions(user_id);
`;

export function openDatabase(dataDir: string): Db {
  fs.mkdirSync(dataDir, { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dataDir, 'blobs'), { recursive: true, mode: 0o700 });
  fs.mkdirSync(path.join(dataDir, 'avatars'), { recursive: true, mode: 0o700 });
  const db = new Database(path.join(dataDir, 'seplex.db'));
  try {
    // 空库原子建表；已有旧版库按版本顺序平滑升级，未标记的旧库一律拒绝。
    db.transaction(() => {
      let version = Number(db.pragma('user_version', { simple: true }));
      if (version === 3) return;
      if (version === 1) {
        const cols = new Set(
          (db.prepare('PRAGMA table_info(groups)').all() as Array<{ name: string }>).map(
            (c) => c.name,
          ),
        );
        const addColumn = (name: string, ddl: string) => {
          if (!cols.has(name)) db.exec(`ALTER TABLE groups ADD COLUMN ${name} ${ddl}`);
        };
        addColumn('announcement', 'TEXT NULL');
        addColumn('announcement_updated_at', 'TEXT NULL');
        addColumn('announcement_updated_by', 'TEXT NULL REFERENCES users(id) ON DELETE SET NULL');
        addColumn('allow_member_mention_all', 'INTEGER NOT NULL DEFAULT 1');
        addColumn('allow_member_edit_name', 'INTEGER NOT NULL DEFAULT 0');
        addColumn('allow_member_edit_description', 'INTEGER NOT NULL DEFAULT 0');
        db.pragma('user_version = 2');
        version = 2;
      }
      if (version === 2) {
        const hasInvites = Boolean(
          db
            .prepare("SELECT 1 FROM sqlite_schema WHERE type = 'table' AND name = 'invites'")
            .get(),
        );
        if (hasInvites) {
          const inviteCols = new Set(
            (db.prepare('PRAGMA table_info(invites)').all() as Array<{ name: string }>).map(
              (c) => c.name,
            ),
          );
          if (!inviteCols.has('note')) {
            db.exec('ALTER TABLE invites ADD COLUMN note TEXT NULL');
          }
          db.exec(`
            CREATE TABLE IF NOT EXISTS invite_usages (
              id TEXT PRIMARY KEY,
              invite_id TEXT NOT NULL REFERENCES invites(id) ON DELETE CASCADE,
              user_id TEXT NULL REFERENCES users(id) ON DELETE SET NULL,
              used_at TEXT NOT NULL
            );
            CREATE INDEX IF NOT EXISTS idx_invite_usages_invite
              ON invite_usages(invite_id, used_at DESC);
          `);
          // 将历史库中 invites.used_at 回填至核销流水表，避免升级后已有单次核销记录丢失。
          db.exec(`
            INSERT INTO invite_usages(id, invite_id, user_id, used_at)
            SELECT
              lower(hex(randomblob(16))),
              i.id,
              CASE WHEN u.id IS NOT NULL THEN i.used_by ELSE NULL END,
              i.used_at
            FROM invites i
            LEFT JOIN users u ON u.id = i.used_by
            WHERE i.used_at IS NOT NULL
              AND NOT EXISTS (SELECT 1 FROM invite_usages iu WHERE iu.invite_id = i.id);
          `);
        }
        db.pragma('user_version = 3');
        return;
      }
      if (version !== 0 || db.prepare('SELECT 1 FROM sqlite_schema LIMIT 1').get()) {
        throw new Error('不支持此数据库格式，请备份后使用空数据目录部署');
      }
      db.exec(SCHEMA_SQL);
      db.pragma('user_version = 3');
    }).immediate();
    db.pragma('journal_mode = WAL');
    db.pragma('foreign_keys = ON');
    return db;
  } catch (error) {
    db.close();
    throw error;
  }
}

export interface MessageRow {
  id: string;
  sender_id: string;
  sender_device_id: string;
  recipient_id: string;
  reply_to_id: string | null;
  created_at: string;
  edited_at: string | null;
  edit_count: number;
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
  reply_to_id: string | null;
  created_at: string;
  edited_at: string | null;
  edit_count: number;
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
