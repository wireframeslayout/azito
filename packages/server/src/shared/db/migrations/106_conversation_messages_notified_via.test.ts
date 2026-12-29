import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import * as notifiedVia from './106_conversation_messages_notified_via';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

describe('migration 106: how a message reached its conversation', () => {
  it('adds notified_via to messages that are already there, with no value, and keeps new values', () => {
    const opened = new Database(':memory:');
    opened.pragma('foreign_keys = ON');
    applyMigrations(opened, {}, notifiedVia.version);
    opened.prepare(`INSERT INTO conversation_messages
      (id, thread_id, from_number, to_number, requested_to_number, from_name, body, notice_id, state)
      VALUES ('m1', 'm1', 1, 2, 2, 'W-1', 'body', 'n1', 'notified')`).run();
    db = opened;

    applyMigrations(opened, {});

    expect(opened.prepare('SELECT notified_via FROM conversation_messages WHERE id = ?').get('m1')).toEqual({ notified_via: null });
    opened.prepare(`INSERT INTO conversation_messages
      (id, thread_id, from_number, to_number, requested_to_number, from_name, body, notice_id, state, notified_via)
      VALUES ('m2', 'm2', 1, 2, 2, 'W-1', 'body', 'n2', 'notified', 'terminal')`).run();
    expect(opened.prepare('SELECT notified_via FROM conversation_messages WHERE id = ?').get('m2')).toEqual({ notified_via: 'terminal' });
  });
});
