// A `many` workflow asked of the hub: the sub-threads are checked one by one, and what would run is shown.
import { randomUUID } from 'crypto';
import fs from 'fs';
import path from 'path';
import Fastify from 'fastify';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { OPERATOR_PRINCIPAL } from '../../../shared/auth/Principal';
import {
  asked, fixture, harness, newThread, runCount, runs, setUp, starter, tearDown, threads, WORKFLOW,
} from '../../../app/testing/workflowStartHarness';
import workflowRunRoutes from './workflowRunRoutes';

const BATCH = `
name = "batch"
label = "Batch"

[target]
many = true

[[steps]]
id = "items"
kind = "threads"
workflow = "flow"
`;

beforeEach(async () => {
  await setUp();
  const dir = path.join(fixture.root, 'workflows');
  fs.writeFileSync(path.join(dir, 'batch.toml'), BATCH);
  fs.writeFileSync(path.join(dir, 'merge-fix.toml'), WORKFLOW.replace('name = "flow"', 'name = "merge-fix"\nstandalone = false'));
});
afterEach(tearDown);

const sub = (parent: number, title: string): number => threads.create({ title, projectId: 1, parentId: parent }).id;
const item = (threadId: number, after: number[] = []) => ({ threadId, request: `do ${threadId}`, after });
const batch = (items: ReturnType<typeof item>[]) => asked({ workflow: 'batch', items });
const found = async (threadId: number, items: ReturnType<typeof item>[]) => (
  (await starter.preview(threadId, batch(items))).problems.map((p) => [p.code, p.threadId ?? null])
);

describe('a workflow run of sub-threads', { timeout: 120_000 }, () => {
  it('shows each item and what would run, and starts only what was shown', async () => {
    const parent = newThread();
    const [first, second] = [sub(parent, 'First'), sub(parent, 'Second')];
    harness.db.prepare("UPDATE project_servers SET input_policy = 'allow' WHERE project_id = 1").run();
    harness.db.prepare("UPDATE tasks SET input_trust = 'untrusted', description = 'from outside' WHERE id = ?").run(second);
    const body = batch([item(first), item(second, [first])]);
    const preview = await starter.preview(parent, body);

    expect(preview.problems).toEqual([]);
    expect(preview.fingerprint).toEqual(expect.any(String));
    expect(preview.steps).toMatchObject([{ kind: 'threads', workflow: 'flow', profiles: [], writes: true }]);
    expect(preview.batch).toMatchObject({
      maxParallel: 3,
      items: [
        { threadId: first, title: 'First', request: `do ${first}`, after: [], external: null },
        { threadId: second, title: 'Second', after: [first], external: { title: 'Second', description: 'from outside' } },
      ],
      workflow: { name: 'flow', layer: 'builtin' },
      fix: { name: 'merge-fix', layer: 'builtin' },
    });
    expect(preview.batch!.workflow!.steps.map((s) => s.id)).toEqual(['plan', 'implement', 'review']);
    expect(preview.target.baseBranch).toBe('main');

    await expect(starter.start(parent, { ...body, fingerprint: '0'.repeat(64), requestId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, code: 'workflow_changed' });
    // Also with nothing to carry out.
    await expect(starter.start(parent, { ...batch([]), fingerprint: '0'.repeat(64), requestId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, code: 'workflow_changed' });
    expect(runCount(parent)).toBe(0);
  });

  it('lists the sub-threads as choices, oldest first, with why one cannot be chosen', async () => {
    const parent = newThread();
    const [free, archived] = [sub(parent, 'Free'), sub(parent, 'Archived')];
    harness.db.prepare("UPDATE tasks SET description = 'what to do' WHERE id = ?").run(free);
    harness.db.prepare("UPDATE tasks SET archived_at = datetime('now'), updated_at = datetime('now', '+1 day') WHERE id = ?").run(archived);

    harness.db.prepare("UPDATE tasks SET source = 'github', source_ref = 'https://github.com/acme/app/issues/12' WHERE id = ?").run(free);

    expect(starter.candidates(parent)).toEqual([
      { threadId: free, title: 'Free', description: 'what to do', issueNumber: 12, unavailable: null },
      { threadId: archived, title: 'Archived', description: null, issueNumber: null, unavailable: { code: 'item_archived' } },
    ]);
    expect(starter.candidates(newThread())).toEqual([]);
  });

  it('says whether a step of the batch\'s own workflow pushes', async () => {
    const dir = path.join(fixture.root, 'workflows');
    const pushing = `${BATCH.replace('name = "batch"', 'name = "pushing"')}
[[steps]]
id = "check"
skill = "plan-skill"
after = ["items"]
confirm = true

[[steps]]
id = "push"
skill = "impl-skill"
after = ["check"]
writes = true
verify = "push"
`;
    fs.writeFileSync(path.join(dir, 'pushing.toml'), pushing);
    const parent = newThread();
    const items = [item(sub(parent, 'One'))];

    expect((await starter.preview(parent, batch(items))).batch!.pushes).toBe(false);
    expect((await starter.preview(parent, asked({ workflow: 'pushing', items }))).batch!.pushes).toBe(true);
  });

  it('asks for the sub-threads where none are listed', async () => {
    const preview = await starter.preview(newThread(), asked({ workflow: 'batch' }));
    expect(preview.problems.map((p) => p.code)).toEqual(['items_required']);
  });

  it('answers a list too large for a snapshot with that reason, not with the server\'s own limit', async () => {
    const app = Fastify();
    app.addHook('onRequest', async (request) => { request.principal = OPERATOR_PRINCIPAL; });
    await app.register(workflowRunRoutes, { starter });
    const items = Array.from({ length: 50 }, (_v, i) => ({ threadId: 1000 + i, request: 'x'.repeat(100_000), after: [] }));
    const url = `/api/threads/${newThread()}/workflow-runs`;
    for (const [path, more] of [['/preview', {}], ['', { fingerprint: '0'.repeat(64), requestId: randomUUID() }]] as const) {
      const response = await app.inject({ method: 'POST', url: `${url}${path}`, payload: { ...batch(items), ...more } });
      expect(response.statusCode).toBe(path === '' ? 409 : 200);
      if (path === '/preview') expect(response.json().problems.map((p: { code: string }) => p.code)).toContain('too_large');
    }
    await app.close();
  });

  it('says of each sub-thread why it cannot be carried out', async () => {
    const parent = newThread();
    const other = newThread();
    const [archived, running, stranger, denied] = [sub(parent, 'a'), sub(parent, 'b'), sub(other, 'c'), sub(parent, 'd')];
    harness.db.prepare("UPDATE tasks SET archived_at = datetime('now') WHERE id = ?").run(archived);
    runs.start(running, { unitId: null, serverName: 'local' });
    harness.db.prepare("UPDATE runs SET status = 'pending_approval' WHERE task_id = ?").run(running);
    harness.db.prepare("UPDATE tasks SET input_trust = 'untrusted' WHERE id = ?").run(denied);
    harness.db.prepare("UPDATE project_servers SET input_policy = 'deny' WHERE project_id = 1").run();

    expect(await found(parent, [item(parent), item(archived), item(running), item(stranger), item(denied), item(999_999)])).toEqual([
      ['item_is_self', parent], ['item_archived', archived], ['item_run_active', running], ['item_not_child', stranger],
      ['input_policy_deny', denied], ['item_not_child', 999_999],
    ]);
  });

  it('refuses another project, a list for a single workflow, and a workflow that does not stand alone', async () => {
    const parent = newThread();
    const moved = sub(parent, 'moved');
    harness.db.prepare("INSERT INTO projects (id, name) VALUES (2, 'other')").run();
    harness.db.prepare('UPDATE tasks SET project_id = 2 WHERE id = ?').run(moved);
    expect(await found(parent, [item(moved)])).toContainEqual(['item_project_mismatch', moved]);
    const listed = await starter.preview(parent, asked({ items: [item(sub(parent, 'x'))] }));
    expect(listed.problems.map((p) => p.code)).toEqual(['items_not_allowed']);
    expect(listed.batch).toBeUndefined();
    const alone = asked({ workflow: 'merge-fix' });
    expect((await starter.preview(parent, alone)).problems.map((p) => p.code)).toEqual(['workflow_not_standalone']);
    await expect(starter.start(parent, { ...alone, fingerprint: '0'.repeat(64), requestId: randomUUID() }))
      .rejects.toMatchObject({ status: 409, code: 'workflow_not_standalone' });
  });
});
