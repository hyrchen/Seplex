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

it('拒绝旧版数据库，不做兼容迁移', () => {
  for (const oldVersion of [1, 2]) {
    const subDir = mkdtempSync(join(dir, `v${oldVersion}-`));
    const legacy = new Database(join(subDir, 'seplex.db'));
    legacy.exec('CREATE TABLE existing(id INTEGER PRIMARY KEY)');
    legacy.pragma(`user_version = ${oldVersion}`);
    legacy.close();
    expect(() => openDatabase(subDir).close()).toThrow(/空数据目录/);
  }
});
