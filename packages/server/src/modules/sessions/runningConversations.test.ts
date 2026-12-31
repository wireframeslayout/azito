import { afterEach, beforeEach, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { conversationWork, type ConversationRunners } from './runningConversations';

let db: SqliteDatabase;
const noRunners = { storedSessionIds: async () => [] } as unknown as ConversationRunners;

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (12, 1, 'Filter')").run();
});
afterEach(() => db.close());

function unfinished(columns: { title: string | null; taskId: number | null; forStep: number }): number {
  const id = db.prepare(`
    INSERT INTO sessions (project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, title, task_id, for_step)
    VALUES (1, 'local', 'claude', 'a', '/w', 'default', 3, ?, ?, ?)
  `).run(columns.title, columns.taskId, columns.forStep).lastInsertRowid;
  db.prepare("INSERT INTO session_commands (id, session_id, generation, kind, state) VALUES ('c', ?, 1, 'send', 'received')").run(id);
  db.prepare("INSERT INTO session_turns (session_id, command_id, state) VALUES (?, 'c', 'running')").run(id);
  return Number(id);
}

it.each([
  ['a chat', { title: 'Look', taskId: 12, forStep: 0 }, 'chat W-3 "Look" has a message that has not ended: stop it in the chat'],
  ['a chat without a title', { title: null, taskId: null, forStep: 0 }, 'chat W-3 has a message that has not ended: stop it in the chat'],
  ['a conversation of a step whose thread is gone', { title: null, taskId: null, forStep: 1 }, 'chat W-3 has a message that has not ended: wait for it to end'],
])('names %s, and where it is stopped', async (_name, columns, line) => {
  unfinished(columns);
  expect(await conversationWork(db, noRunners).find()).toEqual([line]);
});

const IN_TAB = 'press "Stop" in the thread\'s Workflow tab';
const IN_CHAT = "open chat W-3 from its step in the thread's Workflow tab and stop it there";

it.each([
  ['the run goes on', 'running', 0, IN_TAB],
  ['the run waits for a person', 'phase_review', 0, IN_TAB],
  ['the run was stopped and a partner of it has not', 'failed', 1, IN_TAB],
  ['the run was stopped', 'failed', 0, IN_CHAT],
  ['the run has finished', 'review', 0, IN_CHAT],
])('sends a step\'s conversation to a "Stop" only where the screen has one: %s', async (_name, status, stopPending, stop) => {
  const session = unfinished({ title: null, taskId: 12, forStep: 1 });
  const run = db.prepare("INSERT INTO runs (task_id, number, status, engine) VALUES (12, 1, ?, 'steps')").run(status).lastInsertRowid;
  db.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state, session_id) VALUES (?, 'plan', 1, 0, 'done', ?)").run(run, session);
  // Another row of the run, whose stop has not ended.
  db.prepare("INSERT INTO run_steps (run_id, step_id, attempt, lane, state, stop_pending) VALUES (?, 'other', 1, 0, 'cancelled', ?)").run(run, stopPending);
  expect(await conversationWork(db, noRunners).find())
    .toEqual([`a conversation of the workflow of thread 12 "Filter" has a message that has not ended: ${stop}`]);
});
