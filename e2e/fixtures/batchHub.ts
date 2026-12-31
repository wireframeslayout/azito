// A hub for batches of sub-threads, with a scripted `claude` (chatHub.ts): a repository, a workflow for each sub-thread and
// its fix, and the batch that runs them, started and followed over the API.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import { expect } from '@playwright/test';
import { startChatHub, type ChatHub } from './chatHub';

export interface Item { threadId: number; state: string; reason: string | null; current: { label: string } | null }
export interface Progress { status: string; worktreePath: string; steps: Array<{ items?: Item[] }> }
interface Waiting { source: string; itemId: string; rev: string; openFirst: boolean }

const git = (dir: string, ...args: string[]): string => execFileSync(
  'git', ['-C', dir, '-c', 'user.name=e2e', '-c', 'user.email=e2e@example.invalid', ...args], { encoding: 'utf8' },
);
const write = (file: string, content: string): void => {
  fs.mkdirSync(path.dirname(file), { recursive: true });
  fs.writeFileSync(file, content);
};

const steps = (writer: string) => `
[input]
kind = "request"
label = "request"
required = true

[[steps]]
id = "plan"
skill = "e2e-plan"
confirm = true

[[steps]]
id = "work"
skill = "${writer}"
writes = true
`;

export async function startBatchHub() {
  const hub: ChatHub = await startChatHub();
  const get = <T,>(url: string) => hub.harness.api<T>(url);
  const post = <T,>(url: string, body: object) => hub.harness.api<T>(url, { method: 'POST', body: JSON.stringify(body) });
  const skill = (name: string, body: string): void => write(
    path.join(hub.harness.dataDir, 'sidekicks', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n${body}\n`,
  );
  git(hub.projectDir, 'init', '-q', '-b', 'main');
  // The hub's home has none, and a merge of a batch is committed under one.
  git(hub.projectDir, 'config', 'user.name', 'e2e');
  git(hub.projectDir, 'config', 'user.email', 'e2e@example.invalid');
  write(path.join(hub.projectDir, 'shared.txt'), 'base\n');
  git(hub.projectDir, 'add', '-A');
  git(hub.projectDir, 'commit', '-qm', 'base');
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await post('/execution-profiles', { name: 'std', label: 'std', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
  // Two conversations at once beside the hub.
  await hub.harness.api('/servers/local/max-chats', { method: 'PUT', body: JSON.stringify({ maxChats: 2 }) });
  skill('e2e-plan', 'phase:plan {{task.description}}');
  skill('e2e-impl', 'phase:impl {{task.description}}');
  skill('e2e-resolve', 'phase:resolve {{task.description}}');
  const workflows = path.join(hub.harness.dataDir, 'workflows');
  write(path.join(workflows, 'e2e-item.toml'), `name = "e2e-item"\nlabel = "Item"\n${steps('e2e-impl')}`);
  write(path.join(workflows, 'merge-fix.toml'), `name = "merge-fix"\nlabel = "Fix"\nstandalone = false\n${steps('e2e-resolve')}`);
  write(path.join(workflows, 'e2e-batch.toml'), `name = "e2e-batch"\nlabel = "Batch"\n
[target]
many = true

[run]
max_parallel = 2

[[steps]]
id = "items"
kind = "threads"
workflow = "e2e-item"
`);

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

  /** Answers, as a person does from the list of actions, everything that waits for them of a step or a question. */
  async function answerWaiting(answered: string[]): Promise<void> {
    const { items } = await get<{ items: Waiting[] }>('/waiting-items');
    for (const item of items.filter((each) => each.source === 'run_step')) {
      const key = `${item.source}:${item.itemId}:${item.rev}`;
      if (answered.includes(key)) continue;
      // A confirmation has to be opened first; a question of a step does not.
      const answer = item.openFirst ? { action: 'approve' } : { action: 'answer', text: 'this way' };
      await post('/held-answers', { id: randomUUID(), source: item.source, itemId: item.itemId, rev: item.rev, openedDetail: true, answer });
      answered.push(key);
    }
  }

  async function until(parent: number, runId: number, met: (run: Progress) => boolean, answered: string[] = []): Promise<Progress> {
    const deadline = Date.now() + 240_000;
    for (;;) {
      const run = await progress(parent, runId);
      if (met(run)) return run;
      if (Date.now() > deadline) throw new Error(`Timed out: ${JSON.stringify(run)}`);
      await answerWaiting(answered);
      await new Promise((resolve) => setTimeout(resolve, 500));
    }
  }

  return { hub, get, post, threadsOf, start, progress, statesOf, answerWaiting, until };
}
