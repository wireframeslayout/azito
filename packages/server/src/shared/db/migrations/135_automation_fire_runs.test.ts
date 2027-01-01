import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

function withFires(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, 136);
  opened.exec("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')");
  opened.exec("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'parent'), (2, 1, 'child'), (3, 1, 'other child')");
  opened.exec(`INSERT INTO automations (id, thread_id, project_id, name, workflow, default_profile, trigger_json, target_json, max_parallel)
    VALUES (1, 1, 1, 'a', 'w', 'p', '{}', '{}', 1)`);
  opened.exec(`INSERT INTO automation_fires (id, automation_id, number, kind, automation_rev, state, start_request_id, child_thread_id) VALUES
    (1, 1, 1, 'trial', 1, 'reserved', 'no-run', 2), (2, 1, 2, 'trial', 1, 'reserved', 'has-run', 3),
    (3, 1, 3, 'trial', 1, 'reserved', 'not-yet', NULL)`);
  opened.exec("INSERT INTO runs (task_id, number, engine, start_request_id) VALUES (3, 1, 'steps', 'has-run')");
  db = opened;
  return opened;
}

const states = (opened: Database.Database): string[] => opened.prepare('SELECT state FROM automation_fires ORDER BY id').pluck().all() as string[];
const putAway = (opened: Database.Database, id: number): void => {
  opened.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(id);
};

describe('migration 135', () => {
  it('cancels a fire with no run when its own thread is put away', () => {
    const opened = withFires();
    putAway(opened, 2);
    expect(states(opened)).toEqual(['cancelled', 'reserved', 'reserved']);
  });

  it('cancels the fires with no run when the automation\'s thread is put away, and leaves one that has a run', () => {
    const opened = withFires();
    putAway(opened, 1);
    expect(states(opened)).toEqual(['cancelled', 'reserved', 'cancelled']);
  });

  it('leaves nothing of why a fire was waiting on one it cancels', () => {
    const opened = withFires();
    opened.prepare("UPDATE automation_fires SET reason = 'insufficient_resources', reason_detail = 'no room' WHERE id = ?").run(1);
    putAway(opened, 2);
    expect(opened.prepare('SELECT reason, reason_detail AS detail FROM automation_fires WHERE id = 1').get())
      .toEqual({ reason: 'thread_archived', detail: null });
  });

  it('allows one fire for a start request and one number in an automation', () => {
    const opened = withFires();
    const insert = (number: number, request: string) => () => opened.prepare(`INSERT INTO automation_fires
      (automation_id, number, kind, automation_rev, state, start_request_id) VALUES (1, ?, 'trial', 1, 'reserved', ?)`).run(number, request);
    expect(insert(9, 'no-run')).toThrow(/UNIQUE/);
    expect(insert(1, 'new')).toThrow(/UNIQUE/);
  });
});
