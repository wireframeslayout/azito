// A project a batch can be carried out in, on a hub with a scripted `claude`: a git repository, a workflow for each
// sub-thread, its fix, and the batch that runs them.
import { execFileSync } from 'node:child_process';
import { randomUUID } from 'node:crypto';
import fs from 'node:fs';
import path from 'node:path';
import type { ChatHub } from './chatHub';

export const write = (file: string, content: string): void => {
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

export async function setUpBatch(hub: ChatHub): Promise<void> {
  const post = (url: string, body: object) => hub.harness.api(url, { method: 'POST', body: JSON.stringify(body) });
  const git = (...args: string[]) => execFileSync('git', ['-C', hub.projectDir, ...args]);
  git('init', '-q', '-b', 'main');
  // The hub's home has none, and a merge of a batch is committed under one.
  git('config', 'user.name', 'e2e');
  git('config', 'user.email', 'e2e@example.invalid');
  write(path.join(hub.projectDir, 'shared.txt'), 'base\n');
  git('add', '-A');
  git('commit', '-qm', 'base');
  await post('/sessions/trust', { projectId: hub.projectId, serverName: 'local', path: hub.projectDir });
  await post('/execution-profiles', { name: 'std', label: 'std', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [] });
  // Two conversations at once beside the hub.
  await hub.harness.api('/servers/local/max-chats', { method: 'PUT', body: JSON.stringify({ maxChats: 2 }) });
  for (const [name, body] of [['e2e-plan', 'phase:plan'], ['e2e-impl', 'phase:impl'], ['e2e-resolve', 'phase:resolve']]) {
    write(path.join(hub.harness.dataDir, 'sidekicks', name, 'SKILL.md'), `---\nname: ${name}\ndescription: ${name}\n---\n${body} {{task.description}}\n`);
  }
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
}

interface Waiting { source: string; itemId: string; rev: string; openFirst: boolean }

/** Answers, as a person does from the list of actions, everything that waits for them of a step. */
export async function answerWaiting(hub: ChatHub, answered: string[]): Promise<void> {
  const { items } = await hub.harness.api<{ items: Waiting[] }>('/waiting-items');
  for (const item of items.filter((each) => each.source === 'run_step')) {
    const key = `${item.source}:${item.itemId}:${item.rev}`;
    if (answered.includes(key)) continue;
    // A confirmation has to be opened first; a question of a step does not.
    const answer = item.openFirst ? { action: 'approve' } : { action: 'answer', text: 'this way' };
    await hub.harness.api('/held-answers', {
      method: 'POST', body: JSON.stringify({ id: randomUUID(), source: item.source, itemId: item.itemId, rev: item.rev, openedDetail: true, answer }),
    });
    answered.push(key);
  }
}
