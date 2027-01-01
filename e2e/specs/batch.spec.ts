// A batch of sub-threads over the API, on a real hub with a scripted `claude` (fixtures/chatHub.ts): three carried out, one
// of them conflicting, with a question and confirmations answered from the list of actions, a restart, a stop, and going on.
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { test, expect } from '@playwright/test';
import { answerWaiting, setUpBatch } from '../fixtures/batch';
import { startChatHub, type ChatHub } from '../fixtures/chatHub';

let hub: ChatHub;

const get = <T,>(url: string) => hub.harness.api<T>(url);
const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });

interface Item { threadId: number; state: string; reason: string | null }
interface Progress { status: string; worktreePath: string; steps: Array<{ items?: Item[] }> }

test.beforeAll(async () => {
  hub = await startChatHub();
  await setUpBatch(hub);
});
test.afterAll(async () => { await hub.stop(); });

async function threadsOf(titles: string[]): Promise<{ parent: number; subs: number[] }> {
  const { id: parent } = await post<{ id: number }>('/threads', { title: 'batch', projectId: hub.projectId });
  const subs: number[] = [];
  for (const title of titles) subs.push((await post<{ id: number }>(`/threads/${parent}/subthreads`, { title })).id);
  return { parent, subs };
}

async function start(parent: number, items: object[], workspace: 'new' | 'continue'): Promise<number> {
  const body = { workflow: 'e2e-batch', defaultProfile: 'std', workspace, baseBranch: 'main', request: 'Carry them out', items };
  const preview = await post<{ fingerprint: string | null; problems: unknown[] }>(`/threads/${parent}/workflow-runs/preview`, body);
  expect(preview.problems).toEqual([]);
  return (await post<{ run: { id: number } }>(`/threads/${parent}/workflow-runs`, { ...body, fingerprint: preview.fingerprint, requestId: randomUUID() })).run.id;
}

const progress = (parent: number, runId: number) => get<Progress>(`/threads/${parent}/workflow-runs/${runId}`);
const statesOf = async (parent: number, runId: number): Promise<string[]> => (await progress(parent, runId)).steps[0].items?.map((item) => item.state) ?? [];

async function until(parent: number, runId: number, met: (run: Progress) => boolean, answered: string[] = []): Promise<Progress> {
  const deadline = Date.now() + 240_000;
  for (;;) {
    const run = await progress(parent, runId);
    if (met(run)) return run;
    if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(run)}`);
    await answerWaiting(hub, answered);
    await new Promise((resolve) => setTimeout(resolve, 500));
  }
}

test('carries out three, one of which conflicts, across a restart of the hub', async () => {
  test.setTimeout(600_000);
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
