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
    expect(upgraded.pragma('user_version', { simple: true })).toBe(2);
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
