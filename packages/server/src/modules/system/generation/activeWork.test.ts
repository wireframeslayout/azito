import Database from 'better-sqlite3';
import { describe, expect, it } from 'vitest';
import { applyMigrations } from '../../../shared/db/Database';
import { agentProcessSource, databaseSources, findActiveWork, findRunningWork, ServerUnreachableError } from './activeWork';

describe('active work', () => {
  const window = (label: string, panes: () => Promise<Array<{ command: string; known?: boolean }>>, server = 'local') => ({ label, server, panes });
  const windows = () => [
    window('window W-1', async () => [{ command: 'claude' }]),
    window('window W-2', async () => [{ command: 'bash' }]),
    window('window W-3', async () => []),
    window('window W-4', async () => [{ command: 'bash', known: false }]),
    window('window W-5', async () => { throw new ServerUnreachableError('offline'); }, 'mac'),
    window('window W-6', async () => { throw new Error('panes cannot be listed'); }, 'mac'),
  ];

  it('counts a foreground that is not known as running, and never takes "cannot look" as stopped', async () => {
    const found = await findActiveWork([agentProcessSource(windows)]);
    expect(found).toHaveLength(4);
    expect(found[0]).toBe('window W-1 is running claude');
    expect(found[1]).toBe('window W-4 is running an unknown process (started as bash)');
    expect(found[2]).toContain('--accept-unreachable mac');
    expect(found[3]).toContain('panes cannot be listed');
  });

  it('goes on without a server that cannot be reached only when it is named, and says what it skipped', async () => {
    const skipped: string[] = [];
    const found = await findActiveWork([agentProcessSource(windows, new Set(['mac']), (line) => skipped.push(line))]);
    expect(skipped).toEqual(['window W-5 on mac: not checked (offline)']);
    // What is known to run, and a failure that is not the server being unreachable, still refuse.
    expect(found).toHaveLength(3);
  });

  it('counts the turns and questions of unfinished tasks only', async () => {
    const db = new Database(':memory:');
    applyMigrations(db, {});
    db.pragma('foreign_keys = OFF');
    db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
    const add = db.prepare("INSERT INTO tasks (project_id, title, status, pending_questions) VALUES (1, 't', ?, '[{\"q\":1}]')");
    for (const status of ['archived', 'done', 'review', 'open', 'failed', 'waiting_input']) add.run(status);
    db.prepare('INSERT INTO runs (task_id, number, status, pending_questions) SELECT id, 1, status, pending_questions FROM tasks').run();
    const turn = db.prepare("INSERT INTO agent_turns (task_id, kind, nonce) VALUES (?, 'phase', ?)");
    turn.run(1, 'a');
    turn.run(6, 'b');
    const found = await findActiveWork(databaseSources(db));
    expect(found).toEqual([
      'task 6 "t" is waiting for your answer to a question: answer it on the task\'s screen',
      'a turn of task 6 has not ended', 'task 6 has a question waiting for an answer',
    ]);
  });

  it('reports the work of a row without a project too: hiding it would let an update stop it', async () => {
    const db = new Database(':memory:');
    applyMigrations(db, {});
    db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
    db.prepare("INSERT INTO tasks (id, project_id, title, status, pending_questions) VALUES (1, 1, 'visible', 'waiting_input', '[{\"q\":1}]')").run();
    db.prepare("INSERT INTO runs (task_id, number, status, pending_questions) VALUES (1, 1, 'waiting_input', '[{\"q\":1}]')").run();
    db.prepare("INSERT INTO agent_turns (task_id, kind, nonce) VALUES (1, 'phase', 'v')").run();
    db.prepare("INSERT INTO tasks (id, project_id, title, status, pending_questions) VALUES (2, NULL, 'thread', 'waiting_input', '[{\"q\":1}]')").run();
    db.prepare("INSERT INTO runs (task_id, number, status, pending_questions) VALUES (2, 1, 'waiting_input', '[{\"q\":1}]')").run();
    db.prepare("INSERT INTO agent_turns (task_id, kind, nonce) VALUES (2, 'phase', 't')").run();

    const found = await findActiveWork(databaseSources(db));
    expect(found).toEqual([
      'task 1 "visible" is waiting for your answer to a question: answer it on the task\'s screen',
      'task 2 "thread" is waiting for your answer to a question: answer it on the task\'s screen',
      'a turn of task 1 has not ended',
      'a turn of task 2 has not ended',
      'task 1 has a question waiting for an answer',
      'task 2 has a question waiting for an answer',
    ]);
  });

  it.each([
    ['running', 'is running: press "Stop" in the thread\'s Workflow tab'],
    ['phase_review', 'is waiting for you to confirm a step: answer it in Actions, or press "Stop" in the thread\'s Workflow tab'],
    ['waiting_input', 'is waiting for your answer to a question: answer it in Actions, or press "Stop" in the thread\'s Workflow tab'],
  ])('names a workflow as one, with what it waits for and where it is stopped: %s', async (status, said) => {
    const db = new Database(':memory:');
    applyMigrations(db, {});
    db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
    db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (12, 1, 'Filter')").run();
    db.prepare("INSERT INTO runs (task_id, number, status, engine, pending_questions) VALUES (12, 1, ?, 'steps', ?)")
      .run(status, status === 'waiting_input' ? '[{"q":1}]' : null);
    expect(await findActiveWork(databaseSources(db))).toEqual([`workflow of thread 12 "Filter" ${said}`]);
    expect(await findRunningWork(db)).toEqual([{ kind: 'workflow', threadId: 12, title: 'Filter', status, subThreadIds: [], line: `workflow of thread 12 "Filter" ${said}` }]);
  });

  it('sends a running task to where it can be stopped: its screen has no button for that status', async () => {
    const db = new Database(':memory:');
    applyMigrations(db, {});
    db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
    db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (4, 1, 'Loop')").run();
    db.prepare("INSERT INTO runs (task_id, number, status) VALUES (4, 1, 'running')").run();
    expect(await findActiveWork(databaseSources(db)))
      .toEqual(['task 4 "Loop" is running: choose "Stop operation" from the menu of its window']);
  });

  it('reports a source that fails instead of dropping it', async () => {
    expect(await findActiveWork(databaseSources(new Database(':memory:')))).toHaveLength(3);
  });
});
