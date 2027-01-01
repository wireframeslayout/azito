import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Database from 'better-sqlite3';
import Fastify, { type FastifyInstance } from 'fastify';
import { applyMigrations } from '../../shared/db/Database';
import { SqliteWindowRepository } from '../windows/SqliteWindowRepository';
import projectsRoutes, { type ProjectsRouteOptions } from './routes';
import { SqliteProjectRepository } from './SqliteProjectRepository';

let db: Database.Database;
let app: FastifyInstance;
let projects: SqliteProjectRepository;

beforeEach(async () => {
  db = new Database(':memory:');
  applyMigrations(db, {});
  projects = new SqliteProjectRepository(db, new SqliteWindowRepository(db));
  app = Fastify();
  await app.register(projectsRoutes, { projectRepo: projects } as unknown as ProjectsRouteOptions);
});

afterEach(async () => {
  await app.close();
  db.close();
});

const post = (payload: Record<string, unknown>) => app.inject({ method: 'POST', url: '/api/projects', payload });
const slugs = () => projects.findAll().map((project) => project.slug).sort();

describe('the slug of a new project', () => {
  it('numbers the slug of names with no letter or digit, instead of failing on the second', async () => {
    expect((await post({ name: '日本語' })).statusCode).toBe(200);
    expect((await post({ name: '別の名前' })).statusCode).toBe(200);
    expect(slugs()).toEqual(['project', 'project-2']);
  });

  it('creates both of two asked for at once', async () => {
    const answers = await Promise.all([post({ name: 'テスト 1' }), post({ name: '資料 1' })]);
    expect(answers.map((answer) => answer.statusCode)).toEqual([200, 200]);
    expect(slugs()).toEqual(['1', '1-2']);
  });

  it('answers 409 name_taken for a name another project has, on create and on change', async () => {
    const two = await Promise.all([post({ name: '同じ' }), post({ name: '同じ' })]);
    expect(two.map((answer) => answer.statusCode).sort()).toEqual([200, 409]);
    expect(two.find((answer) => answer.statusCode === 409)!.json().code).toBe('name_taken');
    expect((await post({ name: '同じ', slug: 'other' })).json().code).toBe('name_taken');

    const id = (await post({ name: 'two' })).json().id as number;
    const changed = await app.inject({ method: 'PUT', url: `/api/projects/${id}`, payload: { name: '同じ' } });
    expect([changed.statusCode, changed.json().code]).toEqual([409, 'name_taken']);
  });

  it('answers 409 slug_taken for a slug the person named, on create and on change', async () => {
    await post({ name: 'one', slug: 'mine' });
    const again = await post({ name: 'two', slug: 'mine' });
    expect([again.statusCode, again.json().code]).toEqual([409, 'slug_taken']);

    const other = (await post({ name: 'two' })).json().id as number;
    const changed = await app.inject({ method: 'PUT', url: `/api/projects/${other}`, payload: { slug: 'mine' } });
    expect([changed.statusCode, changed.json().code]).toEqual([409, 'slug_taken']);
    expect(slugs()).toEqual(['mine', 'two']);
  });
});
