import { describe, expect, it } from 'vitest';
import Fastify from 'fastify';
import projectsRoutes from './routes';
import type { ClientScope } from '../../shared/auth/Principal';

const repository = (id: number, url: string) => ({ id, url, name: null, provider: 'github', owner: 'o', repoName: 'r', hasToken: false });
const PROJECT = {
  id: 1, name: 'p', slug: 'p', description: null, defaultBranch: null, sidekickPrompt: null, icon: null, color: null, defaultUnitId: null,
  createdAt: 'c', updatedAt: 'u', windows: [],
  repositoryUrl: 'https://user:secret-pat@github.com/o/r.git?token=secret-query',
  repositories: [
    repository(1, 'https://secret-pat@github.com/o/r.git'),
    repository(2, 'git@github.com:o/r.git'),
    repository(3, 'https://secret-pat@[broken'),
  ],
};

async function get(url: string, scope: ClientScope): Promise<string> {
  const app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = { class: 'client', id: 1, scope }; });
  const projectRepo = { findAll: () => [PROJECT], findById: () => PROJECT };
  await app.register(projectsRoutes, { projectRepo } as never);
  const res = await app.inject({ method: 'GET', url });
  await app.close();
  expect(res.statusCode).toBe(200);
  return res.body;
}

describe.each(['/api/projects', '/api/projects/1'])('repository URLs in GET %s', (url) => {
  it('carry no credential for a read client', async () => {
    const body = await get(url, 'read');
    expect(body).not.toContain('secret');
    expect(body).toContain('https://github.com/o/r.git');
    expect(body).toContain('git@github.com:o/r.git');
  });

  it('are unchanged for an operator client', async () => {
    expect(await get(url, 'operator')).toContain('secret-pat');
  });
});
