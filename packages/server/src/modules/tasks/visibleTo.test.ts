import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import type { Principal } from '../../shared/auth/Principal';
import { SqliteTaskRepository } from './SqliteTaskRepository';
import { SqliteTaskTokenRepository } from './tokens/SqliteTaskTokenRepository';
import tasksRoutes, { type TasksRouteOptions } from './routes';
import { visibleActivity, visibleEvent } from './visibleTo';

const READER: Principal = { class: 'client', id: 1, scope: 'read' };
const OPERATORS: Principal[] = [{ class: 'operator' }, { class: 'client', id: 2, scope: 'operator' }];
const SAID = 'what was said in the chat';

let db: SqliteDatabase;
let repo: SqliteTaskRepository;
let app: FastifyInstance;
let principal: Principal;

beforeEach(async () => {
  db = openDatabase(':memory:');
  repo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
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
    const status = { type: 'task:status' as const, payload: { taskId: id, status: 'running', title: SAID } };
    const activity = { taskId: id, taskTitle: SAID };

    expect(visibleEvent(READER, repo, status)).toMatchObject({ payload: { title: `#${id}` } });
    expect(visibleActivity(READER, repo, activity)).toMatchObject({ taskTitle: `#${id}` });
    for (const operator of OPERATORS) {
      expect(visibleEvent(operator, repo, status)).toBe(status);
      expect(visibleActivity(operator, repo, activity)).toBe(activity);
    }
    repo.delete(id);
    expect(visibleActivity(READER, repo, activity)).toMatchObject({ taskTitle: `#${id}` });
  });
});
