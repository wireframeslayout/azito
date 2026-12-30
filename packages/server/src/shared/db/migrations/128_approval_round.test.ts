import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../Database';

let db: SqliteDatabase;

beforeEach(() => {
  db = new Database(':memory:');
  // A database that already has every migration before this one, 127 among them.
  applyMigrations(db, {}, 128);
  db.prepare("INSERT INTO tasks (id, title) VALUES (1, 't')").run();
});

afterEach(() => db.close());

/** As an earlier version of the hub writes a run that waits. */
const insert = (number: number) => db.prepare(`
  INSERT INTO runs (task_id, number, status, engine, pending_operation) VALUES (1, ?, 'pending_approval', 'legacy', 'execute')
`).run(number);

const rounds = () => db.prepare('SELECT approval_round AS round FROM runs ORDER BY id').all();

describe('migration 128: the number of each wait for approval', () => {
  it('leaves the runs that wait at 0', () => {
    insert(1);
    applyMigrations(db, {});
    expect(rounds()).toEqual([{ round: 0 }]);
  });

  it('takes the writes of an earlier version, which keep the number', () => {
    applyMigrations(db, {});
    insert(1);
    db.prepare('UPDATE runs SET approval_round = 3 WHERE number = 1').run();
    db.prepare("UPDATE runs SET status = 'failed' WHERE number = 1").run();
    insert(2);
    expect(rounds()).toEqual([{ round: 3 }, { round: 0 }]);
  });
});
