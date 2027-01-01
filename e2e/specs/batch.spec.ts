// A batch of sub-threads over the API, on a real hub with a scripted `claude` (fixtures/batch.ts): three carried out, one
// of them conflicting, with a question and confirmations answered from the list of actions, a restart, a stop, and going on.
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { startBatchHub } from '../fixtures/batch';

let batch: Awaited<ReturnType<typeof startBatchHub>>;

test.beforeAll(async () => { batch = await startBatchHub(); });
test.afterAll(async () => { await batch.hub.stop(); });

test('carries out three, one of which conflicts, across a restart of the hub', async () => {
  test.setTimeout(600_000);
  const { hub, get, threadsOf, start, until } = batch;
  const { parent, subs: [a, b, c] } = await threadsOf(['a', 'b', 'c']);
  const release = path.join(hub.harness.rootDir, 'release-c');
  const runId = await start(parent, [
    { threadId: a, request: 'ask-first commit:shared.txt=from-a', after: [] },
    { threadId: b, request: 'commit:shared.txt=from-b', after: [] },
    { threadId: c, request: `commit:c.txt=c hold:${release}`, after: [a, b] },
  ], 'new');
  const answered: string[] = [];
  // Both are in, one of them by way of its fix, and the third is at work.
  await until(parent, runId, (run) => run.steps[0].items?.map((item) => item.state).join() === 'done,done,running', answered);
  await hub.harness.restartHub();
  fs.writeFileSync(release, '');
  const ended = await until(parent, runId, (run) => run.status === 'review', answered);

  expect(ended.steps[0].items!.map((item) => item.state)).toEqual(['done', 'done', 'done']);
  expect(fs.readFileSync(path.join(ended.worktreePath, 'shared.txt'), 'utf8')).toBe('resolved\n');
  expect(fs.readFileSync(path.join(ended.worktreePath, 'c.txt'), 'utf8')).toBe('c\n');
  const { events } = await get<{ events: Array<{ kind: string; outcome?: string }> }>(`/threads/${parent}/activity?limit=200`);
  const outcomes = events.filter((event) => event.kind === 'batch_item').map((event) => event.outcome).sort();
  expect(outcomes).toEqual(['conflict', 'merged', 'merged', 'merged']);
});

test('is stopped, and goes on from where it was', async () => {
  test.setTimeout(600_000);
  const { hub, post, threadsOf, start, statesOf, until } = batch;
  const { parent, subs: [a, b] } = await threadsOf(['d', 'e']);
  const release = path.join(hub.harness.rootDir, 'release-e');
  const items = [
    { threadId: a, request: 'commit:d.txt=d', after: [] },
    { threadId: b, request: `commit:e.txt=e hold:${release}`, after: [a] },
  ];
  const first = await start(parent, items, 'new');
  const answered: string[] = [];
  // `running` is said from before the sub-thread's run is made: stopped only once its work is with `claude`.
  await until(parent, first, (run) => run.steps[0].items?.map((item) => item.state).join() === 'done,running'
    && hub.heard('phase:impl', release), answered);
  await post(`/threads/${parent}/workflow-runs/${first}/stop`, {});
  expect(await statesOf(parent, first)).toEqual(['done', 'running']);

  fs.writeFileSync(release, '');
  const second = await start(parent, items, 'continue');
  const ended = await until(parent, second, (run) => run.status === 'review', answered);
  expect(ended.steps[0].items!.map((item) => item.state)).toEqual(['carried', 'done']);
  expect(fs.readFileSync(path.join(ended.worktreePath, 'e.txt'), 'utf8')).toBe('e\n');
});
