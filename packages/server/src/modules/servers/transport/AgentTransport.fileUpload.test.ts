import { afterEach, describe, expect, it, vi } from 'vitest';
import { AgentTransport } from './AgentTransport';

const answer = (result: unknown) => new Response(JSON.stringify({ ok: true, result }), { status: 200 });
const transport = () => new AgentTransport('10.0.0.1', 4021, 'tok', 'system', 'srv', { platform: 'linux', arch: 'x64' });
const commit = (agent: AgentTransport, size: number) => agent.files().commitUpload('/w/.azito-upload-0000000000000000.part', '/w/a', { overwrite: false, size });

afterEach(() => { vi.restoreAllMocks(); vi.unstubAllGlobals(); });

describe('AgentTransport work that grows with a file', () => {
  it('waits longer for a larger file, below fetch’s own 300 s', async () => {
    const deadlines = vi.spyOn(AbortSignal, 'timeout');
    vi.stubGlobal('fetch', vi.fn(async () => answer({ mtimeMs: 1, size: 1 })));
    await commit(transport(), 100 * 1024 * 1024);
    await commit(transport(), 1024 * 1024 * 1024);
    expect(deadlines.mock.calls.map(([ms]) => ms)).toEqual([85_600, 290_000]);
  });

  it('does not shut the agent out when such work passes its deadline', async () => {
    vi.stubGlobal('fetch', vi.fn()
      .mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'))
      .mockImplementation(async () => answer(null)));
    const agent = transport();
    await expect(commit(agent, 1)).rejects.toMatchObject({ name: 'AgentUnreachableError', reason: 'timeout' });
    await expect(agent.files().unlink('/w/a')).resolves.toBeUndefined();
  });
});
