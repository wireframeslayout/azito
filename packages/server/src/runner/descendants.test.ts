import { describe, expect, it } from 'vitest';
import type { ProcessEntry } from '../shared/os/processList';
import { followDescendants, type KnownDescendants } from '../shared/sessionRunner/descendants';
import { DescendantTracker } from './descendants';

const process_ = (pid: number, ppid: number, startMs: number): ProcessEntry => ({ pid, ppid, startMs, executable: null, commandLine: '', rssBytes: null });

describe('the descendants of claude on Windows', () => {
  it('keeps a grandchild it saw after the middle one is gone, and not a stranger that reuses an ID', () => {
    const known: KnownDescendants = new Map();
    followDescendants([process_(20, 10, 12_000), process_(30, 20, 13_000), process_(40, 10, 5000)], 10, 10_000, known);
    expect([...known.keys()]).toEqual([20, 30]);
    const left = followDescendants([process_(30, 20, 13_000), process_(20, 999, 90_000)], 10, 10_000, known);
    expect(left.map((p) => p.pid)).toEqual([30]);
  });

  it('finds the child a known parent left when the parent is gone by the next look', () => {
    const known: KnownDescendants = new Map();
    followDescendants([process_(20, 10, 12_000)], 10, 10_000, known);
    expect(followDescendants([process_(30, 20, 13_000)], 10, 10_000, known).map((p) => p.pid)).toEqual([30]);
  });

  it('ends what is left after claude and records what would not end', async () => {
    const running = [process_(20, 10, 2000), process_(30, 10, 2000)];
    const ended: number[] = [];
    const records: number[][] = [];
    const tracker = new DescendantTracker(10, 1000, {
      list: async () => running.filter((p) => p.pid === 30 || !ended.includes(p.pid)),
      end: (pid) => ended.push(pid),
      record: (list) => records.push(list.map((d) => d.pid)),
    });
    await tracker.finish();
    expect(ended).toEqual([20, 30]);
    // Everything seen is recorded, also what ended: the hub finds children through it.
    expect(records.at(-1)).toEqual([20, 30]);
  });
});
