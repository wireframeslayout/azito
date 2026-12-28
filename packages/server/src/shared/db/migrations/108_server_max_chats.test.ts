import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import * as maxChats from './108_server_max_chats';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

describe('migration 108: per-server limit of chats', () => {
  it('gives existing servers 8, keeps an explicit number and null (unlimited)', () => {
    const opened = new Database(':memory:');
    opened.pragma('foreign_keys = ON');
    applyMigrations(opened, {}, maxChats.version);
    opened.prepare("INSERT INTO servers (name, type) VALUES ('old', 'agent')").run();
    db = opened;

    applyMigrations(opened, {});

    expect(opened.prepare('SELECT max_chats FROM servers WHERE name = ?').get('old')).toEqual({ max_chats: 8 });
    opened.prepare("INSERT INTO servers (name, type, max_chats) VALUES ('unlimited', 'agent', NULL)").run();
    opened.prepare("INSERT INTO servers (name, type, max_chats) VALUES ('three', 'agent', 3)").run();
    expect(opened.prepare('SELECT max_chats FROM servers WHERE name = ?').get('unlimited')).toEqual({ max_chats: null });
    expect(opened.prepare('SELECT max_chats FROM servers WHERE name = ?').get('three')).toEqual({ max_chats: 3 });
  });
});
