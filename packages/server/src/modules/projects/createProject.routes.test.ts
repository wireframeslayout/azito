// `POST /api/projects` keeps what the screen sends: default_branch, icon and color, checked as a change of them is.
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import projectsRoutes, { type ProjectsRouteOptions } from './routes';
import { SqliteProjectRepository } from './SqliteProjectRepository';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';

let db: SqliteDatabase;
let app: FastifyInstance;
let projects: SqliteProjectRepository;

beforeEach(async () => {
  db = openDatabase(':memory:');
  projects = new SqliteProjectRepository(db, { findByProject: () => [], findByProjects: () => new Map() } as never);
  app = Fastify();
  await app.register(projectsRoutes, { projectRepo: projects } as unknown as ProjectsRouteOptions);
});
afterEach(async () => {
  await app.close();
  db.close();
});

const create = (body: object) => app.inject({ method: 'POST', url: '/api/projects', payload: { name: 'P', ...body } });
const kept = (id: number) => {
  const { defaultBranch, icon, color } = projects.findById(id)!;
  return { defaultBranch, icon, color };
};

describe('POST /api/projects', () => {
  it('keeps default_branch, icon and color', async () => {
    const res = await create({ default_branch: 'develop', icon: '🚀', color: '#ff0000' });
    expect(res.statusCode).toBe(200);
    expect(kept(res.json().id)).toEqual({ defaultBranch: 'develop', icon: '🚀', color: '#ff0000' });
  });

  it('keeps what it did before when they are left out or null', async () => {
    for (const body of [{}, { default_branch: null, icon: null, color: null }]) {
      const res = await create({ ...body, name: `P${Object.keys(body).length}` });
      expect(kept(res.json().id)).toEqual({ defaultBranch: 'main', icon: null, color: null });
    }
  });

  it('keeps an empty default_branch, which asks for auto-detection', async () => {
    expect(kept((await create({ default_branch: '' })).json().id).defaultBranch).toBe('');
  });

  it.each([
    [{ default_branch: 'origin/main' }, /default_branch/],
    [{ default_branch: 'refs/heads/main' }, /default_branch/],
    [{ default_branch: 1 }, /default_branch/],
    [{ icon: {} }, /icon/],
    [{ color: 3 }, /color/],
  ])('refuses %j and creates nothing', async (body, error) => {
    const res = await create(body);
    expect(res.statusCode).toBe(400);
    expect(res.json().error).toMatch(error);
    expect(projects.findAll()).toEqual([]);
  });
});
