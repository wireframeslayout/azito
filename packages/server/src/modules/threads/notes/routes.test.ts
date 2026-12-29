import Fastify from 'fastify';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../../../shared/db/Database';
import { KeyedMutex } from '../../../shared/keyedMutex';
import { ThreadGate } from '../ThreadGate';
import { NotificationBus } from '../../notifications/NotificationBus';
import { SqliteThreadRepository } from '../SqliteThreadRepository';
import threadNoteRoutes from './routes';
import { SqliteThreadNoteRepository } from './SqliteThreadNoteRepository';
import type { NotificationEvent } from '../../notifications/NotificationEvent';

const opened: Array<{ db: Database.Database; app: ReturnType<typeof Fastify>; bus: NotificationBus }> = [];

function setup() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'thread')").run();
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    const who = request.headers['x-principal'];
    request.principal = who === 'task' ? { class: 'task', id: 1 }
      : who === 'read' ? { class: 'client', id: 2, scope: 'read' }
        : { class: 'operator' };
  });
  const bus = new NotificationBus();
  const events: NotificationEvent[] = [];
  bus.on((event) => events.push(event));
  void app.register(threadNoteRoutes, {
    notes: new SqliteThreadNoteRepository(db as SqliteDatabase),
    threadGate: new ThreadGate(new SqliteThreadRepository(db as SqliteDatabase), new KeyedMutex()),
    notificationBus: bus,
  });
  opened.push({ db, app, bus });
  return { db, app, events };
}

afterEach(async () => {
  for (const item of opened.splice(0)) {
    await item.app.close();
    item.bus.destroy();
    item.db.close();
  }
});

describe('thread note routes', () => {
  it('requires an operator for both reading and writing', async () => {
    const { app } = setup();
    await app.ready();
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note', headers: { 'x-principal': 'task' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/threads/1/note', headers: { 'x-principal': 'task' }, payload: { body: 'x', baseVersion: 0 } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note', headers: { 'x-principal': 'read' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'PUT', url: '/api/threads/1/note', headers: { 'x-principal': 'read' }, payload: { body: 'x', baseVersion: 0 } })).statusCode).toBe(403);
  });

  it('returns current notes, versions and a body-free version list', async () => {
    const { app, events } = setup();
    await app.ready();
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note' })).json()).toMatchObject({ body: '', version: 0, updatedBy: null, updatedAt: null });
    expect((await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'missing base' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'private text', baseVersion: 0 } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note/versions' })).json()).toEqual([
      expect.objectContaining({ version: 1, updatedBy: { kind: 'operator', id: null } }),
    ]);
    expect(JSON.stringify((await app.inject({ method: 'GET', url: '/api/threads/1/note/versions' })).json())).not.toContain('private text');
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note/versions/1' })).json()).toMatchObject({ body: 'private text', version: 1 });
    expect(events).toEqual([{ type: 'thread-note:updated', payload: { threadId: 1, version: 1 } }]);
  });

  it('returns the latest note for conflicting writes and does not notify same-body retries', async () => {
    const { app, events } = setup();
    await app.ready();
    await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'current', baseVersion: 0 } });
    const same = await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'current', baseVersion: 0 } });
    expect(same.statusCode).toBe(200);
    expect(events).toHaveLength(1);
    const stale = await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'different', baseVersion: 0 } });
    expect(stale.statusCode).toBe(409);
    expect(stale.json()).toMatchObject({ error: 'note_changed', code: 'note_changed', note: { body: 'current', version: 1 } });
  });

  it('accepts only one concurrent first write from version zero', async () => {
    const { app, events } = setup();
    await app.ready();
    const results = await Promise.all(['first', 'second'].map((body) => app.inject({
      method: 'PUT', url: '/api/threads/1/note', payload: { body, baseVersion: 0 },
    })));
    expect(results.map((result) => result.statusCode).sort()).toEqual([200, 409]);
    const current = (await app.inject({ method: 'GET', url: '/api/threads/1/note' })).json();
    expect(['first', 'second']).toContain(current.body);
    expect(current.version).toBe(1);
    expect(results.find((result) => result.statusCode === 409)?.json()).toMatchObject({
      code: 'note_changed', note: { body: current.body, version: 1 },
    });
    expect(events).toHaveLength(1);
  });

  it('enforces the Unicode character limit and maps missing, archived and missing-version states', async () => {
    const { app, db } = setup();
    await app.ready();
    expect((await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: '🙂'.repeat(100_000), baseVersion: 0 } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: '🙂'.repeat(100_001), baseVersion: 1 } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/threads/2/note' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note/versions/2' })).statusCode).toBe(404);
    db.prepare("UPDATE tasks SET archived_at = '2026-01-01' WHERE id = 1").run();
    const archived = await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'blocked', baseVersion: 1 } });
    expect(archived.statusCode).toBe(409);
    expect(archived.json()).toMatchObject({ code: 'thread_archived' });
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note' })).statusCode).toBe(200);
  });
});
