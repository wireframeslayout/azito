import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import Fastify, { type FastifyInstance } from 'fastify';
import sessionsRoutes, { type SessionsRouteOptions } from './sessions';
import type { IServerRepository, ServerConfig } from '../../servers/Server';
import type { TmuxClient } from '../TmuxClient';
import type { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import { KeyedMutex } from '../../../shared/keyedMutex';
import type { IMuxClient } from '../IMuxClient';
import type { MuxDriverRegistry } from '../MuxDriverRegistry';
import type { IFileOps } from '../../../shared/fs/fileOps';

const srv: ServerConfig = { name: 'srv1', type: 'agent', defaultMux: 'tmux', isolationIntent: false } as ServerConfig;
const ok = { code: 0, stdout: '', stderr: '' };
const openWorkspace = vi.fn(async (_s: unknown, name: string, _o?: object) => ({ ref: { kind: 'tmux' as const, workspace: name, window: 'w' }, result: ok }));
const openWindow = vi.fn(async (_s: unknown, workspace: string, _n?: string, _o?: object) => ({ ref: { kind: 'tmux' as const, workspace, window: 'w' }, result: ok }));
const planNewWindowProgram = vi.fn(async () => ({ program: { argv: ['claude'], cols: 80, rows: 24 }, agentSessionId: null }));

/** The host's folders: an agent's, or a Windows one's. */
function filesOf(platform: 'linux' | 'win32', folders: string[]): IFileOps {
  return {
    platform,
    stat: async (p: string) => (folders.includes(p.replace(/\/\.$/, '')) ? { kind: 'directory', size: 0, mtimeMs: 0, mode: 0o755 } : null),
  } as unknown as IFileOps;
}

let app: FastifyInstance;
async function build(files: IFileOps): Promise<void> {
  app = Fastify();
  await app.register(sessionsRoutes, {
    serverRepo: { findByName: () => srv } as unknown as IServerRepository,
    tmux: {} as TmuxClient,
    uiToken: 't',
    windowRepo: {} as SqliteWindowRepository,
    buildSecondaryWindowEnv: () => ({}),
    resourceGuard: undefined as unknown as SessionsRouteOptions['resourceGuard'],
    serverIsolationMutex: new KeyedMutex(),
    muxDriverRegistry: { resolve: () => ({ openWorkspace, openWindow }) as unknown as IMuxClient, availabilityFor: () => ({ available: true }) } as unknown as MuxDriverRegistry,
    hostFiles: () => files,
    planNewWindowProgram,
  });
  await app.ready();
}
const post = (url: string, payload: object) => app.inject({ method: 'POST', url: `/api/servers/srv1/mux/workspaces${url}`, payload });

beforeEach(() => vi.clearAllMocks());
afterEach(async () => { await app.close(); });

describe('the folder a new window is asked to start in', () => {
  const dir = "/home/u/作業 it's (1)";

  it('is given to the mux that makes the window', async () => {
    await build(filesOf('linux', [dir]));
    expect((await post('', { name: 'p', cwd: dir })).statusCode).toBe(200);
    expect((await post('/p/windows', { cwd: dir })).statusCode).toBe(200);
    expect(openWorkspace.mock.calls[0][2]).toMatchObject({ cwd: dir });
    expect(openWindow.mock.calls[0][3]).toMatchObject({ cwd: dir });
  });

  it('is refused with why, before anything is made, where it is not there', async () => {
    await build(filesOf('linux', []));
    for (const res of [
      await post('', { name: 'p', cwd: dir }),
      await post('/p/windows', { cwd: dir }),
      await post('', { name: 'p', launch: { command: 'claude', workingDirectory: dir } }),
    ]) {
      expect(res.statusCode).toBe(400);
      expect(res.json().error).toContain(dir);
    }
    expect(openWorkspace).not.toHaveBeenCalled();
    expect(openWindow).not.toHaveBeenCalled();
    expect(planNewWindowProgram).not.toHaveBeenCalled();
  });

  it('follows the rules of a Windows host, and is one for the window and its program', async () => {
    const win = 'C:\\Users\\u\\my work (1)';
    await build(filesOf('win32', [win]));
    expect((await post('', { name: 'p', cwd: win })).statusCode).toBe(200);
    expect((await post('', { name: 'p', launch: { command: 'claude', workingDirectory: win } })).statusCode).toBe(200);
    expect((await post('', { name: 'p', cwd: 'C:\\other', launch: { command: 'claude', workingDirectory: win } })).statusCode).toBe(400);
    expect((await post('', { name: 'p', cwd: '\\no-drive' })).statusCode).toBe(400);
  });
});
