// A process whose start time the host cannot say is neither signalled nor taken as gone.
import { afterEach, describe, expect, it, vi } from 'vitest';
import type { ProcessEntry } from '../../../shared/os/processList';
import { hangingFromDead } from '../../../shared/sessionRunner/processTree';
import { endProcesses } from './endProcesses';

const entry = (pid: number, ppid: number, startMs: number | null): ProcessEntry => ({ pid, ppid, startMs, executable: null, commandLine: 'claude', rssBytes: null });

afterEach(() => vi.restoreAllMocks());

describe('a process of unknown start', () => {
  it.each([
    ['the one asked for', [entry(900001, 1, null)]],
    ['one below it', [entry(900002, 900001, null), entry(900001, 1, 1_000_000)]],
  ])('is waited for when it is %s', async (_what, first) => {
    const kill = vi.spyOn(process, 'kill').mockImplementation(() => true);
    const list = vi.fn<() => Promise<ProcessEntry[]>>().mockResolvedValue([]);
    for (let look = 0; look < 4; look += 1) list.mockResolvedValueOnce(first);

    await endProcesses(list, [{ pid: 900001, startMs: 1_000_000 }]);

    // It was looked at until it was no longer listed, and the one that could not be told was never signalled.
    expect(list.mock.calls.length).toBeGreaterThan(4);
    const unknown = first.find((p) => p.startMs === null)!.pid;
    expect(kill.mock.calls.map(([pid]) => pid)).not.toContain(unknown);
  });

  it('does not make its ID that of a parent that is gone', () => {
    const processes = [entry(10, 1, null), entry(11, 10, 2_000_000)];
    expect(hangingFromDead(processes, [{ pid: 10, startMs: 1_000_000 }], 5000)).toEqual([]);
  });
});
