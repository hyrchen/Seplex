import Database from 'better-sqlite3';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDatabase } from './db.js';

let dir: string;
beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), 'seplex-db-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

it('空库初始化一次，重启保留现有数据', () => {
  const db = openDatabase(dir);
  db.prepare('INSERT INTO meta(key,value) VALUES (?,?)').run('title', 'Seplex');
  db.close();
  const reopened = openDatabase(dir);
  try {
    expect(reopened.prepare("SELECT value FROM meta WHERE key='title'").pluck().get()).toBe('Seplex');
  } finally {
    reopened.close();
  }
});

it('拒绝未标记的已有数据库，不自动补表', () => {
  const source = new Database(join(dir, 'seplex.db'));
  source.exec('CREATE TABLE existing(id INTEGER PRIMARY KEY)');
  source.close();
  expect(() => openDatabase(dir).close()).toThrow(/空数据目录/);
  const check = new Database(join(dir, 'seplex.db'), { readonly: true });
  try {
    expect(check.prepare("SELECT name FROM sqlite_schema WHERE type='table'").pluck().all()).toEqual(['existing']);
  } finally {
    check.close();
  }
});

it('v1 数据库平滑升级至 v2 并补齐群公告与群权限列', () => {
  const legacy = new Database(join(dir, 'seplex.db'));
  legacy.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE);
    CREATE TABLE groups (
      id TEXT PRIMARY KEY,
      name TEXT NOT NULL,
      description TEXT NULL,
      owner_id TEXT NOT NULL,
      avatar_id TEXT NULL,
      auto_clear_days INTEGER NULL,
      mute_all INTEGER NOT NULL DEFAULT 0,
      invite_code TEXT NULL UNIQUE,
      created_at TEXT NOT NULL,
      updated_at TEXT NOT NULL
    );
    INSERT INTO users(id, username) VALUES ('u1', 'alice');
    INSERT INTO groups(id, name, owner_id, created_at, updated_at)
      VALUES ('g1', '旧群', 'u1', '2026-01-01T00:00:00.000Z', '2026-01-01T00:00:00.000Z');
  `);
  legacy.pragma('user_version = 1');
  legacy.close();

  const upgraded = openDatabase(dir);
  try {
    expect(upgraded.pragma('user_version', { simple: true })).toBe(3);
    const row = upgraded
      .prepare(
        'SELECT announcement, announcement_updated_at, announcement_updated_by, allow_member_mention_all, allow_member_edit_name, allow_member_edit_description FROM groups WHERE id=?',
      )
      .get('g1');
    expect(row).toEqual({
      announcement: null,
      announcement_updated_at: null,
      announcement_updated_by: null,
      allow_member_mention_all: 1,
      allow_member_edit_name: 0,
      allow_member_edit_description: 0,
    });
  } finally {
    upgraded.close();
  }
});

it('v2 数据库平滑升级至 v3 并补齐卡密备注列与历史核销流水', () => {
  const legacy = new Database(join(dir, 'seplex.db'));
  legacy.exec(`
    CREATE TABLE users (id TEXT PRIMARY KEY, username TEXT NOT NULL UNIQUE);
    CREATE TABLE invites (
      id TEXT PRIMARY KEY,
      code TEXT NOT NULL UNIQUE,
      created_by TEXT REFERENCES users(id) ON DELETE SET NULL,
      expires_at TEXT NOT NULL,
      used_at TEXT,
      used_by TEXT,
      created_at TEXT NOT NULL,
      revoked_at TEXT,
      max_uses INTEGER NOT NULL DEFAULT 1,
      used_count INTEGER NOT NULL DEFAULT 0
    );
    INSERT INTO users(id, username) VALUES ('u1', 'alice');
    INSERT INTO invites(id, code, expires_at, used_at, used_by, created_at, max_uses, used_count)
      VALUES
        ('inv-1', 'LEGACY_CODE_1', '2027-01-10T00:00:00.000Z', '2027-01-02T00:00:00.000Z', 'u1', '2027-01-01T00:00:00.000Z', 1, 1),
        ('inv-2', 'LEGACY_CODE_2', '2027-01-10T00:00:00.000Z', '2027-01-02T01:00:00.000Z', 'ghost-user', '2027-01-01T00:00:00.000Z', 1, 1);
  `);
  legacy.pragma('user_version = 2');
  legacy.close();

  const upgraded = openDatabase(dir);
  try {
    expect(upgraded.pragma('user_version', { simple: true })).toBe(3);
    const cols = (upgraded.prepare('PRAGMA table_info(invites)').all() as Array<{ name: string }>).map(
      (c) => c.name,
    );
    expect(cols).toContain('note');
    const usages = upgraded
      .prepare('SELECT invite_id, user_id, used_at FROM invite_usages ORDER BY used_at ASC')
      .all();
    expect(usages).toEqual([
      { invite_id: 'inv-1', user_id: 'u1', used_at: '2027-01-02T00:00:00.000Z' },
      { invite_id: 'inv-2', user_id: null, used_at: '2027-01-02T01:00:00.000Z' },
    ]);
  } finally {
    upgraded.close();
  }
});
