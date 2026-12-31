import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import { up } from './140_automation_authors';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

/** As migration 139 left it, with names alone as allowed authors. */
function migrated(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, 140);
  opened.exec("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')");
  opened.exec("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'a'), (2, 1, 'b')");
  const automation = opened.prepare(`INSERT INTO automations (id, thread_id, project_id, name, workflow, default_profile, trigger_json,
    target_json, max_parallel, enabled) VALUES (?, ?, 1, 'a', 'w', 'p', '{}', ?, 1, 1)`);
  automation.run(1, 1, JSON.stringify({ kind: 'issues', repositoryId: 1, labels: [], allowedAuthors: ['friend'] }));
  automation.run(2, 2, JSON.stringify({ kind: 'fixed', request: 'do' }));
  opened.transaction(() => up(opened))();
  db = opened;
  return opened;
}

describe('migration 140', () => {
  it('drops the names that were kept as allowed authors', () => {
    const targets = migrated().prepare('SELECT target_json FROM automations ORDER BY id').pluck().all() as string[];
    expect(targets.map((target) => JSON.parse(target))).toEqual([
      { kind: 'issues', repositoryId: 1, labels: [], allowedAuthors: [] }, { kind: 'fixed', request: 'do' },
    ]);
  });

  it('leaves a tried fire of an issue alone when the automation goes off, and keeps the issue when it fails', () => {
    const opened = migrated();
    opened.exec("INSERT INTO automation_seen (automation_id, source_key, why) VALUES (1, 'issue:1#1', 'fired'), (1, 'issue:1#2', 'fired')");
    opened.exec(`INSERT INTO automation_fires (id, automation_id, number, kind, automation_rev, state, source_key, start_request_id) VALUES
      (1, 1, 1, 'trial', 1, 'reserved', 'issue:1#1', 'one'), (2, 1, 2, 'due', 1, 'reserved', 'issue:1#2', 'two')`);
    opened.prepare('UPDATE automations SET enabled = 0 WHERE id = 1').run();
    const states = () => opened.prepare('SELECT state FROM automation_fires ORDER BY id').pluck().all();
    expect(states()).toEqual(['reserved', 'cancelled']);
    opened.prepare("UPDATE automation_fires SET state = 'failed' WHERE id = 1").run();
    expect(opened.prepare('SELECT source_key FROM automation_seen').pluck().all()).toEqual(['issue:1#1']);
  });
});
