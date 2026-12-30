import { describe, expect, it, vi } from 'vitest';
import Fastify from 'fastify';
import windowsRoutes from './routes';
import { SqliteWindowRepository } from './SqliteWindowRepository';
import { buildSeededDb, insertProject } from './windowTestDb';
import { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { IMuxClient } from '../tmux/IMuxClient';
import type { HostProfile } from '../../shared/os/hostProfile';

async function register(platform: HostProfile['platform'], body: Record<string, unknown>) {
  const db = buildSeededDb();
  const repo = new SqliteWindowRepository(db);
  const projectId = insertProject(db, 'P');
  const registry = new MuxDriverRegistry();
  registry.register('misao', { kind: 'misao', supportsPaneLabels: false } as unknown as IMuxClient);
  const plainWindowFolder = vi.fn(async (_p: number, _s: unknown, directory: string) => (directory === '/outside' ? null : directory));
  const app = Fastify();
  await app.register(windowsRoutes, {
    windowRepo: repo,
    projectRepo: { findById: () => ({ id: projectId }) },
    serverRepo: { findByName: () => ({ name: 's', type: 'agent', defaultMux: 'misao' }) },
    muxDriverRegistry: registry,
    sessionCaptureService: { scheduleInitialScan: vi.fn() },
    transportFactory: { hostProfileFor: () => ({ platform, arch: 'x64' }) },
    plainWindowFolder,
  } as never);
  const res = await app.inject({
    method: 'POST', url: `/api/projects/${projectId}/windows`,
    payload: { server_name: 's', ref: '{"kind":"misao","workspace":"a","window":"w_01M40229BC46M2RPATEBX4JN25"}', ...body },
  });
  expect(res.statusCode).toBe(200);
  await app.close();
  return { stored: repo.findById(res.json().id)!.workingDirectory, plainWindowFolder };
}

describe('the folder a registered window keeps', () => {
  it('is what can be restored, for a window without an agent', async () => {
    expect((await register('linux', { window_type: 'terminal', working_directory: '/inside' })).stored).toBe('/inside');
    expect((await register('linux', { working_directory: '/outside' })).stored).toBeNull();
  });

  it('is none for a plain window on a Windows host, which could not be made again with one', async () => {
    const { stored, plainWindowFolder } = await register('win32', { working_directory: 'C:\\work' });
    expect(stored).toBeNull();
    expect(plainWindowFolder).not.toHaveBeenCalled();
  });

  it('is what was said for a window with an agent', async () => {
    const { stored } = await register('win32', { window_type: 'agent', worker_type: 'claude', working_directory: 'C:\\work' });
    expect(stored).toBe('C:\\work');
  });
});
