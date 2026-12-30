import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import type { Principal } from '../../shared/auth/Principal';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';
import tasksRoutes, { type TasksRouteOptions } from './routes';
import operationsRoutes, { type OperationsRouteOptions } from '../operations/routes';
import { SqliteSessionRepository } from '../sessions/SqliteSessionRepository';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import windowsRoutes from '../windows/routes';
import { visibleActivity, visibleEvent } from './visibleTo';

const READER: Principal = { class: 'client', id: 1, scope: 'read' };
const OPERATORS: Principal[] = [{ class: 'operator' }, { class: 'client', id: 2, scope: 'operator' }];
const SAID = 'what was said in the chat';

let db: SqliteDatabase;
let repo: SqliteTaskRepository;
let app: FastifyInstance;
let principal: Principal;
let windows: SqliteWindowRepository;

beforeEach(async () => {
  db = openDatabase(':memory:');
  repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  windows = new SqliteWindowRepository(db);
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = principal; });
  await app.register(tasksRoutes, {
    taskRepo: repo,
    windowRepo: { findByTask: () => [], findByTaskIds: () => new Map() },
    projectRepo: { findById: () => null },
    unitRepo: { findById: () => null },
    projectServerRepo: { findByProject: () => [] },
  } as unknown as TasksRouteOptions);
});

afterEach(async () => {
  await app.close();
  db.close();
});

function addThread(origin: string | null, titleFromMain: 0 | 1, title = SAID): number {
  const made = db.prepare('INSERT INTO tasks (project_id, title, thread_origin, title_from_main) VALUES (1, ?, ?, ?)').run(title, origin, titleFromMain);
  return Number(made.lastInsertRowid);
}

/** A run that ended, its summary holding the title of that time. */
function ran(id: number): void {
  const run = repo.currentRun(id);
  repo.updateRun(run, { summaryJson: JSON.stringify({ title: SAID, phases: [] }) });
}

async function read(as: Principal, url: string) {
  principal = as;
  const res = await app.inject({ method: 'GET', url });
  return { status: res.statusCode, body: res.json(), text: res.body };
}

const titleIn = (list: unknown, id: number): unknown => (list as Array<{ id: number; title: string }>).find((t) => t.id === id)?.title;

describe('a thread title made from a chat, as a `read` client gets it', () => {
  it('does not find a thread that never ran, which an operator reads with its title', async () => {
    const id = addThread('chat', 1);
    expect((await read(READER, `/api/tasks/${id}`)).status).toBe(404);
    for (const operator of OPERATORS) {
      expect(await read(operator, `/api/tasks/${id}`)).toMatchObject({ status: 200, body: { title: SAID } });
    }
  });

  it('gets the number in place of the title of a thread that ran, in the list and the detail', async () => {
    const id = addThread('chat', 1);
    ran(id);

    const detail = await read(READER, `/api/tasks/${id}`);
    expect(detail).toMatchObject({ status: 200, body: { title: `#${id}` } });
    expect(detail.text).not.toContain(SAID);
    expect(titleIn((await read(READER, '/api/tasks')).body, id)).toBe(`#${id}`);
    for (const operator of OPERATORS) {
      expect((await read(operator, `/api/tasks/${id}`)).body).toMatchObject({ title: SAID, summaryJson: expect.stringContaining(SAID) });
      expect(titleIn((await read(operator, '/api/tasks')).body, id)).toBe(SAID);
    }
  });

  it('gets the title the user gave, also in the summary of a run from before', async () => {
    const id = addThread('chat', 1);
    ran(id);
    repo.update(id, { title: 'mine' });

    const detail = await read(READER, `/api/tasks/${id}`);
    expect(detail.body).toMatchObject({ title: 'mine' });
    expect(detail.text).not.toContain(SAID);
  });

  it('gets the title of a task as it is', async () => {
    const id = addThread(null, 0, 'a task');
    expect(await read(READER, `/api/tasks/${id}`)).toMatchObject({ status: 200, body: { title: 'a task' } });
  });

  it('gets no kept title in events and agent activity, also of a task that is gone', () => {
    const id = addThread('chat', 1);
    const status = { type: 'task:status' as const, payload: { taskId: id, status: 'running', title: SAID, waitNo: 12 } };
    const activity = { taskId: id, taskTitle: SAID };

    expect(visibleEvent(READER, repo, windows, status)).toMatchObject({ payload: { title: `#${id}` } });
    // The number says nothing of what is asked: a `read` client tells one wait from the next by it.
    expect(visibleEvent(READER, repo, windows, status).payload).toHaveProperty('waitNo', 12);
    expect(visibleActivity(READER, repo, windows, activity)).toMatchObject({ taskTitle: `#${id}` });
    for (const operator of OPERATORS) {
      expect(visibleEvent(operator, repo, windows, status)).toBe(status);
      expect(visibleActivity(operator, repo, windows, activity)).toBe(activity);
    }
    repo.delete(id);
    expect(visibleActivity(READER, repo, windows, activity)).toMatchObject({ taskTitle: `#${id}` });
  });
});

describe('what else of a chat a `read` client is not given', () => {
  it('gets no name with a question or a permission that waits', () => {
    const waiting = { type: 'agent-session:waiting' as const, payload: { sessionId: 1, requestId: 3, number: 7, projectId: 1, serverName: 'local', title: SAID, kind: 'question' as const } };
    expect(visibleEvent(READER, repo, windows, waiting)).toEqual({ ...waiting, payload: { ...waiting.payload, title: null } });
    for (const operator of OPERATORS) expect(visibleEvent(operator, repo, windows, waiting)).toBe(waiting);
  });

  it('gets the number in a summary that repeats the title, of a phase that ended and of a kept run', async () => {
    const id = addThread('chat', 1);
    const completed = { type: 'phase:completed' as const, payload: { taskId: id, unitId: 1, phase: 'planning', summary: { title: SAID, status: 'completed' } } };
    expect(visibleEvent(READER, repo, windows, completed)).toMatchObject({ payload: { summary: { title: `#${id}`, status: 'completed' } } });
    for (const operator of OPERATORS) expect(visibleEvent(operator, repo, windows, completed)).toBe(completed);

    repo.updateRun(repo.currentRun(id), { summaryJson: JSON.stringify({ phases: [{ title: SAID }] }) });
    expect((await read(READER, `/api/tasks/${id}`)).text).not.toContain(SAID);
  });

  /** The window of a chat's CLI, named after the chat as `SessionTerminal` names it. */
  function addChatWindow(): { windowId: number; number: number } {
    const sessions = new SqliteSessionRepository(db);
    const session = sessions.create({
      taskId: null, projectId: 1, serverName: 'local', harness: 'claude', harnessSessionId: 'h', cwd: '/w', configDir: null, model: null, effort: null, permissionMode: 'default',
    });
    const windowId = windows.add({
      ownerType: 'project', projectId: 1, taskId: null, serverName: 'local', tmuxTarget: 'w:1', label: SAID, isPrimary: false,
      windowType: 'agent', workerType: 'claude', workerModel: null, agentSessionId: null, launchCommand: null, workingDirectory: null,
      paneLayout: null, sleeping: false,
    } as Parameters<SqliteWindowRepository['add']>[0]);
    sessions.setWindow(session.id, windowId);
    return { windowId, number: session.number };
  }

  it('gets W-<number> for the window of a chat wherever a window is named', async () => {
    const { windowId, number } = addChatWindow();
    const activity = { serverName: 'local', target: 'w:1', running: true, source: 'manual' as const, operation: false, label: SAID, windowId };
    await app.register(windowsRoutes, {
      windowRepo: windows, projectRepo: { findById: () => ({ id: 1 }) }, taskRepo: repo,
      windowActivityStatusService: { list: async () => [{ windowId, serverName: 'local', target: 'w:1', status: 'idle', completedAt: null, interruptedAt: null, label: SAID }] },
    } as unknown as Parameters<typeof windowsRoutes>[1]);
    await app.register(operationsRoutes, { agentActivityMonitor: { snapshot: () => [activity] }, taskRepo: repo, windowRepo: windows } as unknown as OperationsRouteOptions);
    const urls = ['/api/projects/1/windows', '/api/windows/activity-status', '/api/agent-activity'];

    for (const url of urls) {
      expect((await read(READER, url)).body).toMatchObject([{ label: `W-${number}` }]);
      for (const operator of OPERATORS) expect((await read(operator, url)).body).toMatchObject([{ label: SAID }]);
    }
    const event = { type: 'agent:activity' as const, payload: activity };
    expect(visibleEvent(READER, repo, windows, event)).toMatchObject({ payload: { label: `W-${number}` } });
    for (const operator of OPERATORS) expect(visibleEvent(operator, repo, windows, event)).toBe(event);
    // The window's end is announced after its row is gone.
    windows.remove(windowId);
    expect(visibleEvent(READER, repo, windows, event)).toMatchObject({ payload: { label: `W-${number}` } });
  });

  it('gets the name of a window that was no chat as it is, and none once nothing says whose it was', () => {
    const windowId = Number(db.prepare("INSERT INTO windows (owner_type, project_id, server_name, tmux_target, label) VALUES ('project', 1, 'local', 'w:2', 'build')").run().lastInsertRowid);
    const activity = { serverName: 'local', target: 'w:2', running: true, source: 'manual' as const, operation: false, label: 'build', windowId };
    expect(visibleActivity(READER, repo, windows, activity)).toEqual(activity);
    // The project was deleted: the window's row went with it, and a chat's would have too.
    db.prepare('DELETE FROM projects WHERE id = 1').run();
    expect(visibleActivity(READER, repo, windows, activity).label).toBeUndefined();
    for (const operator of OPERATORS) expect(visibleActivity(operator, repo, windows, activity)).toBe(activity);
  });
});
