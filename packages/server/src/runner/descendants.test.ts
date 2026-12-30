import { describe, expect, it } from 'vitest';
import type { ProcessEntry } from '../shared/os/processList';
import { DescendantTracker, type DescendantTrackerDeps } from './descendants';

const process_ = (pid: number, ppid: number, startMs: number): ProcessEntry => ({ pid, ppid, startMs, executable: null, commandLine: '', rssBytes: null });
const CLAUDE = process_(10, 1, 10_000);

function tracker(running: ProcessEntry[], more: Partial<DescendantTrackerDeps> = {}) {
  const ended: number[] = [];
  const records: string[][] = [];
  const left: number[][] = [];
  let unverified = false;
  const subject = new DescendantTracker(10, {
    list: async () => running.filter((p) => !ended.includes(p.pid)),
    end: (pid) => ended.push(pid),
    record: (list) => records.push(list.map((d) => `${d.pid}@${d.startMs}`)),
    maybeLeft: (pids) => left.push(pids),
    unverified: () => { unverified = true; },
    ...more,
  });
  return { subject, ended, records, left, wasUnverified: () => unverified };
}

describe('the descendants of claude on Windows', () => {
  it('records a new child that reuses the ID of one that ended', async () => {
    const running = [CLAUDE, process_(30, 10, 11_000)];
    const { subject, records } = tracker(running);
    await subject.look();
    running[1] = process_(30, 10, 20_000);
    await subject.look();
    expect(records.at(-1)).toEqual(['30@11000', '30@20000']);
  });

  it('ends what it saw while the parent lived and what lives below that, and only reports what hangs from a dead ID', async () => {
    const running = [CLAUDE, process_(20, 10, 11_000), process_(40, 10, 500)];
    const { subject, ended, left } = tracker(running);
    await subject.look();
    running.splice(0, 1); // claude ends
    running.push(process_(21, 20, 12_000), process_(50, 10, 13_000));
    await subject.finish();
    expect(ended.sort()).toEqual([20, 21]);
    expect(left.at(-1)).toEqual([50]);
  });

  it('says so when the last look could not be made', async () => {
    const { subject, wasUnverified } = tracker([], { list: async () => { throw new Error('no list'); } });
    await subject.finish();
    expect(wasUnverified()).toBe(true);
  });

  it('still ends what lived below the process before, once the harness runs another', async () => {
    const running = [CLAUDE, process_(20, 10, 11_000)];
    const { subject, ended } = tracker(running);
    await subject.look();
    running.splice(0, 1, process_(11, 1, 14_000)); // the process of the next turn; the one before is gone
    subject.moveTo(11);
    running.push(process_(22, 11, 15_000));
    await subject.finish();
    expect(ended.sort()).toEqual([20, 22]);
  });

  it('reads a list asked for before the change against the process of then', async () => {
    const running = [CLAUDE, process_(20, 10, 11_000)];
    let release = (): void => {};
    const gate = new Promise<void>((resolve) => { release = resolve; });
    let calls = 0;
    const { subject, ended } = tracker(running, {
      list: async () => {
        const listed = [...running]; // what is there when it is asked
        if (calls++ === 0) await gate;
        return listed.filter((p) => !ended.includes(p.pid));
      },
    });
    const first = subject.look();
    await new Promise((resolve) => setImmediate(resolve));
    running.splice(0, 1, process_(11, 1, 14_000));
    subject.moveTo(11);
    release();
    await first;
    await subject.finish();
    expect(ended).toEqual([20]);
  });
});
