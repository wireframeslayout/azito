// What the project routes answered before they moved onto the contract (#774). The snapshot is from that code.
import { describe, it, expect, beforeAll, afterAll, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import projectsRoutes, { type ProjectsRouteOptions } from '../modules/projects/routes';
import { SqliteProjectRepository } from '../modules/projects/SqliteProjectRepository';
import { SqliteProjectServerRepository } from '../modules/projects/SqliteProjectServerRepository';
import { SqliteProjectSecretRepository } from '../modules/projects/SqliteProjectSecretRepository';
import { openDatabase, type SqliteDatabase } from '../shared/db/Database';
import { createSecretFileGuard } from '../shared/os/secretFileGuard';
import { KeyedMutex } from '../shared/keyedMutex';
import { initSecretBox } from '../shared/crypto/SecretBox';
import { bodyVariants, recordResponses, type Call } from '../test/recordResponses';

const issue = {
  number: 5, title: 'Bug', body: 'text', state: 'open', labels: [{ name: 'bug', color: 'f00' }], user: { login: 'u', avatarUrl: 'a' },
  createdAt: 'c', updatedAt: 'u', htmlUrl: 'h',
};
const pull = { ...issue, state: 'merged', headBranch: 'h', fromFork: false, baseBranch: 'main', draft: false };
const remoteIssue = { ...issue, user: { ...issue.user, id: 9 }, viaApp: false, fromElsewhere: false, isPullRequest: false };
const gitProvider = {
  listIssues: async () => ({ issues: [remoteIssue], page: 1, hasMore: false }),
  searchIssues: async () => [remoteIssue],
  getIssue: async (_repo: unknown, n: number) => { if (n === 9) throw new Error('gone'); return remoteIssue; },
  listPullRequests: async () => ({ pullRequests: [pull], page: 2, hasMore: true }),
  getPullRequest: async () => pull,
};
const server = { name: 'local', type: 'local', isolationIntent: false };

let app: FastifyInstance;
let projectRepo: SqliteProjectRepository;
let db: SqliteDatabase;
let root: string;

beforeAll(async () => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'contract-projects-'));
  initSecretBox(path.join(root, 'master.key'), createSecretFileGuard(process.platform, process.env));
  db = openDatabase(path.join(root, 'data.db'), { secretFileGuard: createSecretFileGuard(process.platform, process.env) });
  projectRepo = new SqliteProjectRepository(db, { findByProject: () => [], findAll: () => [] } as never);
  app = Fastify();
  app.addHook('onRequest', async (request) => { request.principal = { class: 'operator' }; });
  await app.register(projectsRoutes, {
    projectRepo,
    projectServerRepo: new SqliteProjectServerRepository(db),
    projectSecretRepo: new SqliteProjectSecretRepository(db),
    taskRepo: {}, gitProvider, tmux: {},
    serverRepo: { findByName: (name: string) => (name === 'local' ? server : null), findMetaByNames: () => [server] },
    transportFactory: { hostProfileFor: () => ({ platform: 'linux', arch: 'x64' }) },
    muxDriverRegistry: { resolve: () => { throw new Error('no mux'); } },
    originationService: { create: () => 11 }, serverIsolationMutex: new KeyedMutex(),
    repoDiscovery: { discover: vi.fn(async () => [{ relativePath: '.', absolutePath: '/w', remotes: [{ name: 'origin', url: 'https://github.com/o/r.git', parsed: { provider: 'github', owner: 'o', repoName: 'r' } }] }]) },
    localRepoCloneService: { clone: async () => {} },
    distributionStateRepo: { findManyByRepositoryIds: () => [] }, fetchDistributionService: null,
    closeProject: async () => ({ left: [], reopen: () => {} }),
  } as unknown as ProjectsRouteOptions);
});
afterAll(async () => {
  await app.close();
  db.close();
  fs.rmSync(root, { recursive: true, force: true });
});

const env = '/api/projects/1/servers/local';
const CALLS: Call[] = [
  ['POST', '/api/projects', { name: 'My App', description: 'd', sidekick_prompt: 's', extra: 1 }],
  ['POST', '/api/projects', { name: 'x', slug: 'Bad Slug' }],
  ['POST', '/api/projects', {}],
  ['POST', '/api/projects'],
  ['POST', '/api/projects', { name: 'other', slug: 'my-app' }],
  ['GET', '/api/projects?x=1'],
  ['GET', '/api/projects/1'],
  ['GET', '/api/projects/99'],
  ['PUT', '/api/projects/1', { name: 'n', repository_url: 'https://github.com/o/r.git', default_branch: 'main', icon: 'i', color: null, default_unit_id: null }],
  ['PUT', '/api/projects/1', { default_branch: 5 }],
  ['PUT', '/api/projects/1', { default_branch: 'refs/heads/x' }],
  ['PUT', '/api/projects/1', { slug: '' }],
  ['PUT', '/api/projects/99', {}],
  ['POST', '/api/projects/1/repositories', { url: 'https://github.com/o/r.git', name: 'r', provider: 'github', owner: 'o', repo_name: 'r' }],
  ['POST', '/api/projects/1/repositories', { url: 'https://github.com/o/r.git', token: ' t ' }],
  ['POST', '/api/projects/1/repositories', {}],
  ['POST', '/api/projects/99/repositories', { url: 'u' }],
  ['POST', '/api/projects/1/repositories/bulk', { repositories: [{ url: 'https://github.com/o/s.git' }, { url: '' }, { url: 'https://github.com/o/r.git' }] }],
  ['POST', '/api/projects/1/repositories/bulk', { repositories: [{ url: 'https://u:p@h/x.git' }] }],
  ['POST', '/api/projects/1/repositories/bulk', { repositories: 'x' }],
  ['POST', '/api/projects/1/repositories/bulk', []],
  ['PUT', env, { working_directory: '/w', branch: 'main', tmux_session: ' s ', input_policy: 'deny', distribute_code: true, distribution_repository_id: 1, extra: 1 }],
  ['PUT', env],
  ['PUT', env, { branch: 5 }],
  ['PUT', env, { working_directory: 5 }],
  ['PUT', env, { input_policy: 'allow' }],
  ['PUT', env, { input_policy: 'x' }],
  ['PUT', env, { distribute_code: 'false' }],
  ['PUT', env, { distribution_repository_id: '1' }],
  ['PUT', env, { distribution_repository_id: 99 }],
  ['PUT', '/api/projects/99/servers/local', {}],
  ['GET', '/api/projects/1/servers'],
  ['GET', '/api/projects/99/servers'],
  ['GET', `${env}/discover-repositories`],
  ['GET', '/api/projects/1/servers/none/discover-repositories'],
  ['POST', `${env}/clone-local`, { repository_id: 1, target_directory: '/tmp/x' }],
  ['POST', `${env}/clone-local`, { repository_id: 1, target_directory: 'rel' }],
  ['POST', `${env}/clone-local`],
  ['POST', '/api/projects/1/servers/none/clone-local', {}],
  ['GET', '/api/projects/1/remote-issues?repo_id=1&state=all&page=2&per_page=5&fresh=1'],
  ['GET', '/api/projects/1/remote-issues'],
  ['GET', '/api/projects/1/remote-issues?repo_id=2'],
  ['GET', '/api/projects/1/remote-issues/search?repo_id=1&q=bug'],
  ['GET', '/api/projects/1/remote-issues/search?repo_id=1'],
  ['GET', '/api/projects/1/remote-issues/5?repo_id=1'],
  ['GET', '/api/projects/1/remote-issues/9?repo_id=1'],
  ['GET', '/api/projects/1/remote-issues/x?repo_id=1'],
  ['GET', '/api/projects/1/remote-pulls?repo_id=1'],
  ['GET', '/api/projects/1/remote-pulls/5?repo_id=1'],
  ['GET', '/api/projects/1/remote-pulls/0?repo_id=1'],
  ['POST', '/api/projects/1/import-issue', { repo_id: 1, issue_number: 5, unit_id: 1 }],
  ['POST', '/api/projects/1/import-issue', { repo_id: 1 }],
  ['POST', '/api/projects/1/import-issue', { repo_id: 1, issue_number: 9, unit_id: 1 }],
  ['POST', '/api/projects/1/secrets', { name: 'TOKEN_A', value: 'v' }],
  ['POST', '/api/projects/1/secrets', { name: 'bad-name', value: 'v' }],
  ['POST', '/api/projects/1/secrets', { name: 'B', value: 5 }],
  ['GET', '/api/projects/1/secrets'],
  ['DELETE', '/api/projects/1/secrets/TOKEN_A'],
  ['DELETE', '/api/projects/1/secrets/TOKEN_A'],
  ['DELETE', '/api/projects/1/servers/local'],
  ['DELETE', '/api/projects/1/repositories/2'],
  ['DELETE', '/api/projects/abc/repositories/x'],
  ['DELETE', '/api/projects/99'],
  ['DELETE', '/api/projects/1'],
];

describe('project routes', () => {
  it('answer as recorded', async () => {
    expect(await recordResponses(app, CALLS)).toMatchSnapshot();
  });

  // A project of its own: the calls above end by deleting theirs, and a missing one is refused before its body is read.
  it('treats unusual bodies the same', async () => {
    const id = projectRepo.create('bodies', 'bodies');
    const calls = [
      ...bodyVariants('POST', '/api/projects'),
      ...bodyVariants('PUT', `/api/projects/${id}/servers/local`),
      ...bodyVariants('POST', `/api/projects/${id}/repositories/bulk`),
    ];
    expect(await recordResponses(app, calls)).toMatchSnapshot();
  });
});
