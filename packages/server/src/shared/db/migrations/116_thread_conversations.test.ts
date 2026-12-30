import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import * as threadConversations from './116_thread_conversations';

let db: Database.Database | undefined;

afterEach(() => {
  db?.close();
  db = undefined;
});

/** A database of the version before, with a task and a chat in it. */
function before(): Database.Database {
  const opened = new Database(':memory:');
  opened.pragma('foreign_keys = ON');
  applyMigrations(opened, {}, threadConversations.version);
  opened.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  opened.prepare("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'task')").run();
  opened.prepare("INSERT INTO sessions (id, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, title) VALUES (1, 1, 1, 'local', 'claude', 'h', '/tmp', 'default', 1, 'chat')").run();
  db = opened;
  return opened;
}

const titleOfThread = (opened: Database.Database): unknown => opened.prepare('SELECT title FROM tasks WHERE id = 1').pluck().get();

describe('migration 116', () => {
  it('adds the columns with their defaults and changes nothing that was there', () => {
    const opened = before();
    const task = opened.prepare('SELECT * FROM tasks').get() as object;
    const session = opened.prepare('SELECT * FROM sessions').get() as object;

    applyMigrations(opened, {});

    expect(opened.prepare('SELECT * FROM tasks').get()).toEqual({ ...task, thread_origin: null, title_from_main: 0 });
    expect(opened.prepare('SELECT * FROM sessions').get()).toEqual({ ...session, archived_with_thread: 0, create_request_id: null, create_request: null, no_file_tools: 0, cli_record_conversation: null });
  });

  it.each([
    ['a plain write', "UPDATE sessions SET title = 'next' WHERE id = 1"],
    ['the first message', "UPDATE sessions SET title = 'next', title_source = 'first_message' WHERE id = 1"],
    ['a generated title', "UPDATE sessions SET title = 'next', title_source = 'generated' WHERE id = 1"],
    ['the name of the user', "UPDATE sessions SET title = 'next', title_source = 'user' WHERE id = 1"],
  ])('gives the thread the name of its main conversation on %s', (_name, write) => {
    const opened = before();
    applyMigrations(opened, {});
    opened.prepare('UPDATE tasks SET main_session_id = 1, title_from_main = 1 WHERE id = 1').run();

    opened.prepare(write).run();

    expect(titleOfThread(opened)).toBe('next');
  });

  it('leaves a thread that does not follow, and empties one whose conversation lost its name', () => {
    const opened = before();
    applyMigrations(opened, {});
    opened.prepare('UPDATE tasks SET main_session_id = 1 WHERE id = 1').run();
    opened.prepare("UPDATE sessions SET title = 'next' WHERE id = 1").run();
    expect(titleOfThread(opened)).toBe('task');

    opened.prepare('UPDATE tasks SET title_from_main = 1 WHERE id = 1').run();
    opened.prepare('UPDATE sessions SET title = NULL WHERE id = 1').run();
    expect(titleOfThread(opened)).toBe('');
  });
});
