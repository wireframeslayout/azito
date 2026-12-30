import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { ActionService } from '../actions/ActionService';
import { SqliteActionRepository } from '../actions/SqliteActionRepository';
import { NotificationBus } from '../notifications/NotificationBus';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { ConversationThreadTools } from './ConversationThreadTools';
import { SqliteThreadNoteRepository } from './notes/SqliteThreadNoteRepository';
import { ThreadNoteService } from './notes/ThreadNoteService';
import { SqliteThreadReferenceRepository } from './references/SqliteThreadReferenceRepository';
import { SqliteThreadRepository } from './SqliteThreadRepository';

let db: SqliteDatabase;
let tools: ConversationThreadTools;
/** Whether each check of the key was made inside a transaction. */
let checks: boolean[];
let sessionId: number;

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one')").run();
  const threads = new SqliteThreadRepository(db);
  const thread = threads.create({ title: 't', projectId: 1 }).id;
  sessionId = Number(db
    .prepare("INSERT INTO sessions (number, task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode) VALUES (1, ?, 1, 'local', 'claude', 'h', '/w', 'default')")
    .run(thread).lastInsertRowid);
  const sessions = new SqliteSessionRepository(db);
  const bus = new NotificationBus();
  checks = [];
  tools = new ConversationThreadTools({
    findSession: (id) => sessions.find(id),
    servers: { findByName: () => ({}) as never },
    threads,
    archive: { underParent: async () => { throw new Error('not used'); } },
    actions: new ActionService(new SqliteActionRepository(db), threads, () => {}),
    references: new SqliteThreadReferenceRepository(db),
    notes: new ThreadNoteService(new SqliteThreadNoteRepository(db), bus),
    notificationBus: bus,
    answers: { handOver: async () => { throw new Error('not used'); } },
  });
});

afterEach(() => db.close());

const caller = () => ({ sessionId, isCurrent: () => { checks.push(db.inTransaction); return true; } });

describe('ConversationThreadTools', () => {
  it('checks the key in the transaction of the write and answers without waiting', () => {
    const results = [
      tools.act(caller(), { kind: 'todo', title: 'do', irreversible: false, evidence: [{ type: 'reason', text: 'why' }] }),
      tools.addReference(caller(), { kind: 'url', target: 'https://example.com' }),
      tools.updateNote(caller(), { body: 'note', baseVersion: (tools.updateNote(caller(), {}) as { version: string }).version }),
    ];
    expect(results.some((result) => result instanceof Promise)).toBe(false);
    expect(checks.length).toBe(4);
    expect(checks.every(Boolean)).toBe(true);
  });

  it.each([
    ['UPDATE sessions SET archived_at = datetime(\'now\')', 'conversation_archived'],
    ['UPDATE sessions SET task_id = NULL', 'conversation_without_thread'],
    ['UPDATE sessions SET for_step = 1', 'step_conversation'],
  ])('refuses after %s', (sql, code) => {
    db.prepare(sql).run();
    expect(() => tools.updateNote(caller(), {})).toThrow(expect.objectContaining({ code }));
  });
});
