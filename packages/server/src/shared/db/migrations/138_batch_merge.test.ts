import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

describe('migration 138: what merging a batch keeps', () => {
  it('leaves the rows there are with nothing known and nothing asked', () => {
    const db = new Database(':memory:');
    db.pragma('foreign_keys = ON');
    applyMigrations(db, {}, 138);
    db.exec(`
      INSERT INTO projects (id, name) VALUES (1, 'p');
      INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'parent'), (2, 1, 'child');
      INSERT INTO runs (id, task_id, number) VALUES (1, 1, 1);
      INSERT INTO run_steps (id, run_id, step_id, attempt, lane, state) VALUES (1, 1, 'items', 1, 0, 'running');
      INSERT INTO run_items (id, run_step_id, seq, thread_id, after_json, fingerprint, state) VALUES (1, 1, 0, 2, '[]', 'x', 'running');
      INSERT INTO run_item_attempts (item_id, number, kind, start_request_id) VALUES (1, 1, 'work', 'r');
    `);

    applyMigrations(db, {}, 139);

    expect(db.prepare('SELECT batch_head AS head FROM run_steps').get()).toEqual({ head: null });
    expect(db.prepare('SELECT seen_head AS seen FROM run_items').get()).toEqual({ seen: null });
    expect(db.prepare('SELECT conflict_files AS files, remerge_asked AS asked FROM run_item_attempts').get()).toEqual({ files: null, asked: 0 });
  });
});
