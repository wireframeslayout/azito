import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import windowFileRoutes from './windowFileRoutes';
import type { Window } from './Window';
import { mapAppError } from '../../app/mapAppError';
import { evaluateRouteAuth } from '../../shared/auth/routeAuth';
import type { Principal } from '../../shared/auth/Principal';
import { GitNotFoundError } from '../../shared/exec/commandSpec';
import { LocalFileOps, localFileOpsHost } from '../../shared/fs/LocalFileOps';
import type { IFileOps } from '../../shared/fs/fileOps';
import { FileSearchService } from '../files/FileSearchService';
import { StartLocationPolicy, type StartLocationDeps } from '../sessions/StartLocationPolicy';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import type { TransportFactory } from '../servers/transport/TransportFactory';

const PRINCIPALS: Record<string, Principal> = {
  operator: { class: 'operator' },
  clientOperator: { class: 'client', scope: 'operator', id: 1 },
  clientRead: { class: 'client', scope: 'read', id: 2 },
  task7: { class: 'task', id: 7 },
  agent: { class: 'agent' },
};

let base: string;
let project: string;
let app: FastifyInstance;

beforeEach(() => {
  base = fs.realpathSync.native(fs.mkdtempSync(path.join(os.tmpdir(), 'azito-window-files-')));
  project = path.join(base, 'project');
  fs.mkdirSync(path.join(project, 'src'), { recursive: true });
  fs.writeFileSync(path.join(project, 'src', 'alpha.ts'), '');
  fs.mkdirSync(path.join(base, 'outside'));
  fs.writeFileSync(path.join(base, 'outside', 'alpha-secret.ts'), '');
});

afterEach(async () => {
  await app.close();
  fs.rmSync(base, { recursive: true, force: true });
});

interface Setup {
  window?: Partial<Window>;
  projectFolder?: string | null;
  files?: IFileOps;
  scoped?: boolean;
  /** Listing the worktrees fails with this. */
  worktreeError?: Error;
  /** Hooks added before the route is registered. */
  hooks?: (app: FastifyInstance) => void;
}

/** The real route, folder policy and file search on this host's files; only the records are given. */
async function build({ window = {}, projectFolder = project, files = new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: base })), scoped = false, worktreeError, hooks }: Setup = {}): Promise<void> {
  const transportFactory = {
    hostProfileFor: () => undefined,
    getTransport: () => ({ files: () => files }),
  } as unknown as TransportFactory;
  const projectServerRepo = { find: () => projectFolder === null ? null : { workingDirectory: projectFolder } };
  const locations = new StartLocationPolicy({
    serverRepo: { findByName: () => ({ name: 'local', type: 'local' }) },
    projectServerRepo,
    transportFactory,
    worktreeServiceFactory: { create: () => ({ list: async () => { if (worktreeError) throw worktreeError; return []; } }) },
  } as unknown as StartLocationDeps);
  const record = { id: 3, projectId: 7, taskId: null, serverName: 'local', workingDirectory: project, ...window } as Window;

  app = Fastify();
  hooks?.(app);
  app.addHook('onRequest', async (request, reply) => {
    request.principal = PRINCIPALS[(request.headers['x-who'] as string | undefined) ?? 'operator'];
    if (!evaluateRouteAuth(request.principal, request).allowed && scoped) return reply.status(403).send({ error: 'operator_required' });
  });
  app.setErrorHandler((error, _request, reply) => {
    const mapped = mapAppError(error);
    if (!mapped) return reply.status(500).send({ error: (error as Error).message });
    return reply.status(mapped.status).send(mapped.body);
  });
  await app.register(windowFileRoutes, {
    windowRepo: { findById: (id: number) => id === 3 ? record : undefined },
    folders: { taskRepo: { findById: () => null }, projectServerRepo, locations } as never,
    searchService: new FileSearchService(transportFactory),
  });
  await app.ready();
}

const get = (url = '/api/windows/3/files?q=alpha', who?: string) => app.inject({ method: 'GET', url, ...(who ? { headers: { 'x-who': who } } : {}) });

describe('GET /api/windows/:id/files: who may call it', () => {
  it.each([true, false])('is for the operator only (scoped=%s)', async (scoped) => {
    await build({ scoped });
    for (const who of ['task7', 'agent', 'clientRead']) expect((await get(undefined, who)).statusCode).toBe(403);
    for (const who of ['operator', 'clientOperator']) expect((await get(undefined, who)).statusCode).toBe(200);
  });
});

describe('GET /api/windows/:id/files: which files', () => {
  it('answers the paths from the working folder of the window, without asking for trust', async () => {
    await build();
    const response = await get();
    expect(response.statusCode).toBe(200);
    expect(response.json()).toEqual({ files: ['src/alpha.ts'] });
  });

  it('searches the project folder of a window that records no folder', async () => {
    await build({ window: { workingDirectory: null } });
    expect((await get()).json()).toEqual({ files: ['src/alpha.ts'] });
  });

  it('refuses a folder outside the project folder', async () => {
    await build({ window: { workingDirectory: path.join(base, 'outside') } });
    const response = await get();
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'outside_project' });
  });

  it('refuses a folder that is a link to outside', async () => {
    const link = path.join(project, 'link');
    fs.symlinkSync(path.join(base, 'outside'), link, 'junction');
    await build({ window: { workingDirectory: link } });
    const response = await get();
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'outside_project' });
  });

  it.each([
    ['a project with no folder', { projectFolder: null }, 'no_project_folder'],
    ['no project', { window: { projectId: null } }, 'no_project'],
  ])('refuses a window of %s', async (_name, setup, code) => {
    await build(setup);
    const response = await get();
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code });
  });

  it('answers 404 for a window that is not there', async () => {
    await build();
    const response = await get('/api/windows/99/files?q=alpha');
    expect(response.statusCode).toBe(404);
    expect(response.json()).toMatchObject({ code: 'window_not_found' });
  });

  it.each([
    ['git is not there', new GitNotFoundError('no git')],
    ['git refuses the repository', new Error('fatal: detected dubious ownership')],
  ])('refuses a folder that cannot be checked because %s', async (_name, worktreeError) => {
    const elsewhere = path.join(base, 'outside');
    await build({ window: { workingDirectory: elsewhere }, worktreeError });
    const response = await get();
    expect(response.statusCode).toBe(409);
    expect(response.json()).toMatchObject({ code: 'folder_check_failed' });
    expect(response.body).not.toContain('dubious');
  });

  it('answers 503 for an agent that cannot be reached', async () => {
    const files = { realpath: async () => { throw new AgentUnreachableError('local', 'circuit_open'); } } as unknown as IFileOps;
    await build({ files });
    expect((await get()).statusCode).toBe(503);
  });
});

describe('GET /api/windows/:id/files: a caller that gives up', () => {
  it('stops the walk, sends and reports nothing, and still releases what waits for the connection', async () => {
    const files = new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: base }));
    let walking!: (signal: AbortSignal) => void;
    const walkStarted = new Promise<AbortSignal>((resolve) => { walking = resolve; });
    vi.spyOn(files, 'walk').mockImplementation((_root, { signal }) => new Promise((_resolve, reject) => {
      signal!.addEventListener('abort', () => reject(signal!.reason));
      walking(signal!);
    }));
    const released = vi.fn();
    const failed = vi.fn();
    await build({
      files,
      hooks: (server) => {
        server.addHook('onRequest', async (_request, reply) => { reply.raw.once('close', released); });
        server.addHook('onError', async () => { failed(); });
      },
    });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });

    const caller = new AbortController();
    const answer = fetch(`${address}/api/windows/3/files?q=alpha`, { signal: caller.signal });
    const signal = await walkStarted;
    expect(signal.aborted).toBe(false);
    caller.abort();
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' });

    await vi.waitFor(() => expect(released).toHaveBeenCalledTimes(1));
    expect(signal.aborted).toBe(true);
    expect(failed).not.toHaveBeenCalled();
  });

  it('starts no walk when the caller left while the folder was being checked', async () => {
    const files = new LocalFileOps(localFileOpsHost({ platform: process.platform, homeDir: base }));
    const realpath = files.realpath.bind(files);
    let asked!: () => void;
    const checking = new Promise<void>((resolve) => { asked = resolve; });
    let proceed!: () => void;
    const held = new Promise<void>((resolve) => { proceed = resolve; });
    vi.spyOn(files, 'realpath').mockImplementation(async (p) => { asked(); await held; return realpath(p); });
    const walk = vi.spyOn(files, 'walk');
    const closed = vi.fn();
    const failed = vi.fn();
    await build({
      files,
      hooks: (server) => {
        server.addHook('onRequest', async (_request, reply) => { reply.raw.once('close', closed); });
        server.addHook('onError', async () => { failed(); });
      },
    });
    const address = await app.listen({ port: 0, host: '127.0.0.1' });

    const caller = new AbortController();
    const answer = fetch(`${address}/api/windows/3/files?q=alpha`, { signal: caller.signal });
    await checking;
    caller.abort();
    await expect(answer).rejects.toMatchObject({ name: 'AbortError' });
    await vi.waitFor(() => expect(closed).toHaveBeenCalledTimes(1));
    proceed();
    // The handler runs on after this: give it the turns it needs before looking at what it did.
    await new Promise((resolve) => setTimeout(resolve, 100));

    expect(walk).not.toHaveBeenCalled();
    expect(failed).not.toHaveBeenCalled();
  });
});
