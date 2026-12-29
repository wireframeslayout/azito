import Fastify from 'fastify';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../../../shared/db/Database';
import { NotificationBus } from '../../notifications/NotificationBus';
import threadNoteRoutes from './routes';
import { SqliteThreadNoteRepository } from './SqliteThreadNoteRepository';
import { ThreadNoteService } from './ThreadNoteService';
import type { NotificationEvent } from '../../notifications/NotificationEvent';

const opened: Array<{ db: Database.Database; app: ReturnType<typeof Fastify>; bus: NotificationBus }> = [];

function setup() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'thread'), (2, NULL, 'loose thread')").run();
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    const who = request.headers['x-principal'];
    request.principal = who === 'task' ? { class: 'task', id: 1 }
      : who === 'read' ? { class: 'client', id: 2, scope: 'read' }
        : who === 'conversation' ? { class: 'session', id: 7, projectId: 1 }
        : { class: 'operator' };
  });
  const bus = new NotificationBus();
  const events: NotificationEvent[] = [];
  bus.on((event) => events.push(event));
  void app.register(threadNoteRoutes, {
    notes: new ThreadNoteService(new SqliteThreadNoteRepository(db as SqliteDatabase), bus),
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
    for (const url of ['/api/threads/1/note', '/api/threads/1/note/versions', '/api/threads/1/note/versions/1']) {
      expect((await app.inject({ method: 'GET', url, headers: { 'x-principal': 'conversation' } })).statusCode).toBe(403);
    }
  });

  it('returns current notes, versions and a body-free version list', async () => {
    const { app, events } = setup();
    await app.ready();
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note' })).json()).toMatchObject({ body: '', version: 0, updatedBy: null, updatedAt: null });
    expect((await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'missing base' } })).statusCode).toBe(400);
    expect((await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'private text', baseVersion: 0 } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note/versions' })).json()).toEqual([
      expect.objectContaining({ version: 1, updatedBy: { kind: 'operator' } }),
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
    expect((await app.inject({ method: 'GET', url: '/api/threads/999/note' })).statusCode).toBe(404);
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note/versions/2' })).statusCode).toBe(404);
    db.prepare("UPDATE tasks SET archived_at = '2026-01-01' WHERE id = 1").run();
    const archived = await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: { body: 'blocked', baseVersion: 1 } });
    expect(archived.statusCode).toBe(409);
    expect(archived.json()).toMatchObject({ code: 'thread_archived' });
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/note' })).statusCode).toBe(200);
  });

  it('allows a note on a projectless thread', async () => {
    const { app } = setup();
    await app.ready();
    const saved = await app.inject({ method: 'PUT', url: '/api/threads/2/note', payload: { body: 'cross-project note', baseVersion: 0 } });
    expect(saved.statusCode).toBe(200);
    expect(saved.json()).toMatchObject({ body: 'cross-project note', version: 1 });
  });

  it('accepts 100,000 escaped emoji characters under the two-megabyte body limit', async () => {
    const { app } = setup();
    await app.ready();
    const escapedEmoji = '\\ud83d\\ude42';
    const payload = `{"body":"${escapedEmoji.repeat(100_000)}","baseVersion":0}`;
    const response = await app.inject({
      method: 'PUT', url: '/api/threads/1/note', payload,
      headers: { 'content-type': 'application/json' },
    });
    expect(response.statusCode).toBe(200);
    expect(response.json().body).toBe('🙂'.repeat(100_000));
  });

  it('rejects a lone surrogate without echoing the invalid body', async () => {
    const { app } = setup();
    await app.ready();
    const malformed = `{"body":"a${String.fromCharCode(92)}ud800b","baseVersion":0}`;
    const response = await app.inject({ method: 'PUT', url: '/api/threads/1/note', payload: malformed, headers: { 'content-type': 'application/json' } });
    expect(response.statusCode).toBe(400);
    expect(response.json()).toMatchObject({ code: 'invalid_request' });
    expect(response.body).not.toContain('ud800');
  });
});
