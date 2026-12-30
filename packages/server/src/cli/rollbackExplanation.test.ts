import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { rollbackDatabaseNote, undeliveredAnswerCount } from './rollbackExplanation';

let dir: string;
let file: string;

beforeEach(() => {
  dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-rollback-note-'));
  file = path.join(dir, 'data.db');
});
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function answerTables(): Database.Database {
  const db = new Database(file);
  db.exec(`
    CREATE TABLE actions (id INTEGER PRIMARY KEY, state TEXT NOT NULL, answer_id TEXT, delivered_at TEXT);
    CREATE TABLE held_answers (id TEXT PRIMARY KEY, source TEXT NOT NULL, item_id TEXT NOT NULL, state TEXT NOT NULL);
  `);
  return db;
}

describe('rollback explanation', () => {
  it('prints the complete same-file note with two pending answers', () => {
    expect(rollbackDatabaseNote(true, 2, 'v0.15.0-rc.1')).toBe(' It uses the same database v0.15.0-rc.1. Writes made after the upgrade remain. Answers and confirmations the earlier version does not know about are not shown there; they will appear after upgrading again. 2 decided answers have not reached their conversation; they will be delivered after upgrading again.');
  });

  it('prints the complete different-file note with no pending-answer row', () => {
    expect(rollbackDatabaseNote(false, 0, 'v0.13.0')).toBe(" It uses a different database v0.13.0. What was written after the upgrade stays in the current version's database and is not shown by the earlier version.");
  });

  it('does not claim same or different when the target is unknown', () => {
    expect(rollbackDatabaseNote(undefined, undefined)).toBe(' What you see after rolling back depends on whether the earlier version uses the same database file; this cannot be determined here.');
  });

  it('counts pending action and held answers once, without writing to the database', () => {
    const db = answerTables();
    db.exec(`
      INSERT INTO actions VALUES (1, 'answered', 'held-action', NULL);
      INSERT INTO actions VALUES (2, 'answered', 'plain-action', NULL);
      INSERT INTO actions VALUES (3, 'done', 'delivered-action', 'now');
      INSERT INTO held_answers VALUES ('held-action', 'action', '1', 'held');
      INSERT INTO held_answers VALUES ('other', 'wiki_proposal', '4', 'held');
      INSERT INTO held_answers VALUES ('returned', 'wiki_proposal', '6', 'returned');
      INSERT INTO held_answers VALUES ('sent', 'wiki_proposal', '5', 'sent');
    `);
    db.close();

    expect(undeliveredAnswerCount(file)).toBe(3);
    const check = new Database(file, { readonly: true, fileMustExist: true });
    expect(check.prepare('SELECT state FROM actions ORDER BY id').all()).toEqual([
      { state: 'answered' }, { state: 'answered' }, { state: 'done' },
    ]);
    check.close();
  });

  it('returns zero and handles databases with no answer tables or no database', () => {
    const db = new Database(file);
    db.exec('CREATE TABLE old_rows (id INTEGER)');
    db.close();
    expect(undeliveredAnswerCount(file)).toBe(0);
    expect(undeliveredAnswerCount(path.join(dir, 'missing.db'))).toBeUndefined();
  });

  it('omits a count when an answer table is malformed or unreadable', () => {
    const db = new Database(file);
    db.exec('CREATE TABLE actions (id INTEGER)');
    db.close();
    expect(undeliveredAnswerCount(file)).toBe(0);
    fs.writeFileSync(path.join(dir, 'broken.db'), 'not sqlite');
    expect(undeliveredAnswerCount(path.join(dir, 'broken.db'))).toBeUndefined();
  });
});
