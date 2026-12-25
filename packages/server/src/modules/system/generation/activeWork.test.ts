import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../../../shared/db/Database';
import { agentProcessSource, databaseSources, findActiveWork } from './activeWork';

describe('active work', () => {
  it('sees an agent running in a window whatever the task status says, and never takes "cannot look" as stopped', async () => {
    const found = await findActiveWork([agentProcessSource(() => [
      { label: 'window W-1', foregroundCommands: async () => ['claude'] },
      { label: 'window W-2', foregroundCommands: async () => ['bash'] },
      { label: 'window W-3', foregroundCommands: async () => [] },
      { label: 'window W-4', foregroundCommands: async () => { throw new Error('unreachable'); } },
    ])]);
    expect(found).toEqual(['window W-1 is running claude', 'window W-4: could not be checked (unreachable)']);
  });

  it('sees running turns and unanswered questions', async () => {
    const db = new Database(':memory:');
    applyMigrations(db, {});
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
    db.prepare("INSERT INTO tasks (project_id, title, status, pending_questions) VALUES (1, 't', 'open', '[{\"q\":1}]')").run();
    const found = await findActiveWork(databaseSources(db));
    expect(found).toEqual(['task 1 has a question waiting for an answer']);
  });

  it('reports a source that fails instead of dropping it', async () => {
    expect(await findActiveWork(databaseSources(new Database(':memory:')))).toHaveLength(3);
  });
});
