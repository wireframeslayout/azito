import Fastify from 'fastify';
import Database from 'better-sqlite3';
import { afterEach, describe, expect, it } from 'vitest';
import { applyMigrations, type SqliteDatabase } from '../../../shared/db/Database';
import { SqliteThreadActivityRepository } from './SqliteThreadActivityRepository';
import { ThreadActivity } from './ThreadActivity';
import routes from './routes';

const opened: Array<{ db: Database.Database; app: ReturnType<typeof Fastify> }> = [];

function setup() {
  const db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (id, name, slug) VALUES (1, 'p', 'p')").run();
  db.prepare("INSERT INTO tasks (id, project_id, title) VALUES (1, 1, 'Thread')").run();
  const app = Fastify();
  app.addHook('onRequest', async (request) => {
    request.principal = request.headers['x-principal'] === 'reader' ? { class: 'client', id: 2, scope: 'read' } : { class: 'operator' };
  });
  void app.register(routes, { activity: new ThreadActivity(new SqliteThreadActivityRepository(db as SqliteDatabase), () => []) });
  opened.push({ db, app });
  return { db, app };
}

afterEach(async () => {
  for (const { db, app } of opened.splice(0)) {
    await app.close();
    db.close();
  }
});

describe('thread activity route', () => {
  it('validates limit and cursor, and reports a missing thread', async () => {
    const { app } = setup();
    await app.ready();
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/activity?limit=0' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/activity?limit=201' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/activity?before=garbage' })).statusCode).toBe(400);
    expect((await app.inject({ method: 'GET', url: '/api/threads/999/activity' })).json()).toMatchObject({ error: 'thread_not_found', code: 'thread_not_found' });
  });

  it('allows only the operator and returns the default empty page', async () => {
    const { app } = setup();
    await app.ready();
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/activity', headers: { 'x-principal': 'reader' } })).statusCode).toBe(403);
    expect((await app.inject({ method: 'GET', url: '/api/threads/1/activity' })).json()).toEqual({ events: [], next: null });
  });
});
