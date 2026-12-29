import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentTransport } from '../servers/transport/AgentTransport';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import type { ServerConfig } from '../servers/Server';
import { GitDiffService } from './GitDiffService';

/**
 * Nobody may be waiting for a count any more, so what stops git on an agent is the time limit sent with each command: the
 * agent applies it (agent/runRoute.test.ts).
 */
describe('getStat on an agent server', () => {
  afterEach(() => vi.restoreAllMocks());

  it('sends the 10 second limit and the read-only environment with every git command', async () => {
    const sent: Array<{ args: string[]; timeoutMs: number; env: Record<string, string>; dropEnv: string[] }> = [];
    vi.spyOn(globalThis, 'fetch').mockImplementation(async (url, init) => {
      // What the hub asks before it sends a `dropEnv`.
      if (String(url).endsWith('/api/host')) {
        return new Response(JSON.stringify({ platform: 'linux', arch: 'x64', shell: null, runFeatures: ['dropEnv'] }));
      }
      const body = JSON.parse(init!.body as string);
      if (String(url).endsWith('/api/fileops')) {
        return new Response(JSON.stringify({ ok: true, result: { kind: 'directory', size: 0, mtimeMs: 0, mode: 0o755 } }));
      }
      sent.push(body);
      const stdout = body.args.includes('--is-inside-work-tree') ? 'true\n' : '';
      return new Response(JSON.stringify({ outcome: 'result', exitCode: 0, signal: null, stdout, stderr: '' }));
    });
    const transport = new AgentTransport('10.0.0.1', 4021, 'tok', 'system', 'srv', { platform: 'linux', arch: 'x64' });
    const service = new GitDiffService({ getTransport: () => transport } as unknown as TransportFactory);

    await service.getStat({ name: 'srv', type: 'agent' } as ServerConfig, '/repo', 'main', { worktree: true });

    expect(sent.length).toBeGreaterThanOrEqual(6);
    expect(sent.map((spec) => spec.timeoutMs)).toEqual(sent.map(() => 10_000));
    expect(sent.map((spec) => spec.env)).toEqual(sent.map(() => ({ GIT_NO_LAZY_FETCH: '1', GIT_ALLOW_PROTOCOL: '', LC_ALL: 'C' })));
    expect(sent.map((spec) => spec.dropEnv)).toEqual(sent.map(() => ['GIT_CONFIG']));
  });
});
