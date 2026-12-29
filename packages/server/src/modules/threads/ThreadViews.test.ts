import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { SqliteThreadRepository } from './SqliteThreadRepository';
import { SqliteThreadViewRepository } from './SqliteThreadViewRepository';
import { ThreadViews } from './ThreadViews';

let db: SqliteDatabase;
let threads: SqliteThreadRepository;
let views: ThreadViews;
const activity = new Map<number, 'idle' | 'running' | 'waiting' | 'background' | 'needs_resolution' | 'unreachable'>();

beforeEach(() => {
  db = openDatabase(':memory:');
  threads = new SqliteThreadRepository(db);
  views = new ThreadViews(new SqliteThreadViewRepository(db), (ids) => new Map(ids.map((id) => [id, activity.get(id) ?? 'idle'])));
  activity.clear();
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'one', 'one'), (2, 'two', 'two')").run();
});

afterEach(() => db.close());

function addConversation(taskId: number, projectId: number, activityState: 'idle' | 'running' | 'waiting' | 'background' | 'needs_resolution' | 'unreachable', archived = false, forStep = false): number {
  const result = db.prepare(`
    INSERT INTO sessions (task_id, project_id, server_name, harness, harness_session_id, cwd, permission_mode, number, archived_at, for_step)
    VALUES (?, ?, 'local', 'claude', ?, '/repo', 'bypassPermissions', (SELECT COALESCE(MAX(number), 0) + 1 FROM sessions), ?, ?)
  `).run(taskId, projectId, `h-${Math.random()}`, archived ? '2025-01-01 00:00:00' : null, forStep ? 1 : 0);
  const id = Number(result.lastInsertRowid);
  activity.set(id, activityState);
  return id;
}

describe('ThreadViews', () => {
  it('counts open, working and waiting conversations, chooses the oldest active main, and hides workflow steps', () => {
    const thread = threads.create({ title: 'Thread', projectId: 1 });
    const oldest = addConversation(thread.id, 1, 'idle');
    addConversation(thread.id, 1, 'running');
    addConversation(thread.id, 1, 'background');
    addConversation(thread.id, 1, 'waiting');
    addConversation(thread.id, 1, 'needs_resolution');
    addConversation(thread.id, 1, 'running', true);
    addConversation(thread.id, 1, 'running', false, true);

    const detail = views.detail(thread.id);

    expect(detail?.mainSessionId).toBe(oldest);
    expect(detail?.conversations).toEqual({ open: 5, working: 2, waiting: 2 });
    expect(detail?.conversationList).toHaveLength(6);
  });

  it('preserves an explicitly selected main session and reports open children', () => {
    const root = threads.create({ title: 'Root', projectId: 1 });
    const child = threads.create({ title: 'Child', projectId: 1, parentId: root.id });
    const selected = addConversation(child.id, 1, 'unreachable');
    db.prepare('UPDATE tasks SET main_session_id = ? WHERE id = ?').run(selected, child.id);

    expect(views.detail(root.id)).toMatchObject({
      subthreadCount: 1,
      subthreads: [{ id: child.id, mainSessionId: selected, conversations: { open: 1, working: 0, waiting: 0 } }],
    });
  });

  it('falls back to the oldest active conversation when the selected main is archived', () => {
    const thread = threads.create({ title: 'Thread', projectId: 1 });
    const oldest = addConversation(thread.id, 1, 'idle');
    const selected = addConversation(thread.id, 1, 'waiting');
    db.prepare('UPDATE tasks SET main_session_id = ? WHERE id = ?').run(selected, thread.id);
    db.prepare("UPDATE sessions SET archived_at = '2025-01-01 00:00:00' WHERE id = ?").run(selected);
    expect(views.detail(thread.id)?.mainSessionId).toBe(oldest);
  });
});
