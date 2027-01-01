// The run snapshot of a workflow with a `threads` step: what it holds, that its fingerprint covers all of it, and that
// only a whole one is read back.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterAll, beforeAll, describe, expect, it } from 'vitest';
import type { ExecutionProfile } from '../../profiles/ExecutionProfile';
import { parseWorkflowToml } from '../workflowSchema';
import { buildRunSnapshot, type RunSnapshotInput } from './buildRunSnapshot';
import type { RunSnapshotSources } from './snapshotSourceTypes';
import { hashRunSnapshot, parseRunSnapshot } from './fingerprint';
import type { SnapshotBatchItem, WorkflowRunSnapshot } from './RunSnapshotContent';

const PARENT = `name = "batch"
label = "Batch"
[target]
many = true
[run]
max_parallel = 2
[[steps]]
id = "items"
kind = "threads"
workflow = "one"
[[steps]]
id = "review"
skill = "review"
conversation = "new"
confirm = true
`;

const childToml = (name: string, skill: string): string => `name = "${name}"
label = "${name}"
[input]
kind = "request"
[[steps]]
id = "plan"
skill = "${skill}"
confirm = true
[[steps]]
id = "implement"
skill = "${skill}"
writes = true
`;

let skillDir: string;
beforeAll(() => { skillDir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-batch-snapshot-')); });
afterAll(() => fs.rmSync(skillDir, { recursive: true, force: true }));

interface World {
  workflows: Record<string, string>;
  skills: Record<string, string>;
}

const world = (): World => ({
  workflows: { batch: PARENT, one: childToml('one', 'work'), 'merge-fix': childToml('merge-fix', 'fix') },
  skills: { review: 'Review', work: 'Work', fix: 'Fix' },
});

const sourcesOf = ({ workflows, skills }: World): RunSnapshotSources => ({
  workflow: (name) => (workflows[name] === undefined ? { kind: 'not_found' } : {
    kind: 'found', raw: workflows[name],
    loaded: { workflow: parseWorkflowToml(workflows[name]), layer: 'builtin', overrides: [], version: 'v', source: name },
  }),
  profile: (name) => ({
    id: 1, name, harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [], rev: 1,
  }) as unknown as ExecutionProfile,
  skill: (name) => (skills[name] === undefined ? { kind: 'not_found' } : { kind: 'found', layer: 'builtin', body: skills[name], dir: skillDir }),
  module: () => null,
});

const item = (threadId: number, more: Partial<SnapshotBatchItem> = {}): SnapshotBatchItem => ({
  threadId, title: `t${threadId}`, request: `do ${threadId}`, after: [], inputTrust: 'trusted', selfReviewMaxAttempts: null, ...more,
});

const input = (batch: RunSnapshotInput['batch'], workflowName = 'batch'): RunSnapshotInput => ({
  workflowName,
  projectId: 1,
  defaultProfile: 'std',
  batch,
  target: {
    server: {
      name: 'local', workingDirectory: '/work', branch: null, type: 'local', host: null, agentPort: null, sshHost: null,
      isolationIntent: false, distributeCode: false, distributionRepositoryId: null,
    },
    branches: { base: 'main', target: '', work: '' },
    task: { title: 'Parent', description: 'All', workingDirectory: null, skipPr: false, selfReviewMaxAttempts: null },
    project: { sidekickPrompt: null },
    repository: null,
    secrets: { namesDigest: 'b'.repeat(64) },
  },
});

const items = (): SnapshotBatchItem[] => [item(2), item(3, { after: [2] }), item(4)];

function built(batch: RunSnapshotInput['batch'] = { items: items() }, from: World = world()): WorkflowRunSnapshot {
  const result = buildRunSnapshot(input(batch), sourcesOf(from));
  if (!result.ok) throw new Error(result.problems.map((p) => p.message).join('; '));
  return result.snapshot;
}

const problemsOf = (batch: RunSnapshotInput['batch'], from: World = world(), workflowName = 'batch') => {
  const result = buildRunSnapshot(input(batch, workflowName), sourcesOf(from));
  return result.ok ? [] : result.problems.map((p) => [p.code, p.threadId ?? null]);
};

describe('the run snapshot of a threads step', () => {
  it('holds the items in order, the number at once and both workflows, sharing skills and profiles', () => {
    const snapshot = built();
    expect(snapshot.batch).toMatchObject({ maxParallel: 2, skipPr: true });
    expect(snapshot.batch!.items.map((i) => i.threadId)).toEqual([2, 3, 4]);
    expect([snapshot.batch!.child.workflow.name, snapshot.batch!.fix.workflow.name]).toEqual(['one', 'merge-fix']);
    expect(Object.keys(snapshot.skills)).toEqual(['fix', 'review', 'work']);
    expect(Object.keys(snapshot.profiles)).toEqual(['std']);
    expect(parseRunSnapshot(JSON.stringify(snapshot))).toEqual(snapshot);
  });

  it('has a fingerprint that everything of the batch changes', () => {
    const base = hashRunSnapshot(built());
    expect(hashRunSnapshot(built())).toBe(base);
    const [a, b, c] = items();
    const changed: Array<[RunSnapshotInput['batch'], World?]> = [
      [{ items: [{ ...a, request: 'else' }, b, c] }],
      [{ items: [{ ...a, title: 'else' }, b, c] }],
      [{ items: [a, b, { ...c, after: [2] }] }],
      [{ items: [c, a, b] }],
      [{ items: [a, b] }],
      [{ items: items(), maxParallel: 1 }],
      [{ items: [a, b, { ...c, inputTrust: 'untrusted', external: { title: 't4', description: '' } }] }],
      [{ items: [a, b, { ...c, selfReviewMaxAttempts: 1 }] }],
      [{ items: items() }, { ...world(), skills: { ...world().skills, work: 'Work more' } }],
      [{ items: items() }, { ...world(), skills: { ...world().skills, fix: 'Fix more' } }],
      [{ items: items() }, { ...world(), workflows: { ...world().workflows, one: childToml('one', 'work').replace('label = "one"', 'label = "1"') } }],
      [{ items: items() }, { ...world(), workflows: { ...world().workflows, 'merge-fix': childToml('merge-fix', 'fix') + 'label = "w"\n' } }],
    ];
    const hashes = changed.map(([batch, from]) => hashRunSnapshot(built(batch, from)));
    expect(new Set([base, ...hashes]).size).toBe(changed.length + 1);
  });

  it('is not read back with a step that writes after a batch whose sub-threads nobody confirms', () => {
    const writes = { ...world(), workflows: { ...world().workflows, batch: `${PARENT.replace('conversation = "new"\nconfirm = true\n', 'conversation = "new"\n')}writes = true\n` } };
    const snapshot = built({ items: items() }, writes);
    expect(() => parseRunSnapshot(JSON.stringify(snapshot))).not.toThrow();
    const unconfirmed = structuredClone(snapshot);
    for (const step of unconfirmed.batch!.child.steps) {
      step.confirm = false;
      if ('writes' in step) (step as { writes: boolean }).writes = false;
    }
    expect(() => parseRunSnapshot(JSON.stringify(unconfirmed))).toThrow('writes = true needs a confirm = true step');
  });

  it('says which item cannot be carried out and why', () => {
    expect(problemsOf(undefined)).toEqual([['items_required', null]]);
    expect(problemsOf({ items: [] })).toEqual([['items_required', null]]);
    expect(problemsOf({ items: Array.from({ length: 51 }, (_v, i) => item(i + 2)) })).toEqual([['items_too_many', null]]);
    expect(problemsOf({ items: items(), maxParallel: 4 })).toEqual([['max_parallel_invalid', null]]);
    expect(problemsOf({ items: [item(2), item(2)] })).toEqual([['item_duplicate', 2]]);
    expect(problemsOf({ items: [item(2, { request: '  ' })] })).toEqual([['item_request_empty', 2]]);
    expect(problemsOf({ items: [item(2, { after: [2] })] })).toEqual([['item_after_self', 2]]);
    expect(problemsOf({ items: [item(2, { after: [9] })] })).toEqual([['item_after_unknown', 2]]);
    expect(problemsOf({ items: [item(2), item(3, { after: [2, 2] })] })).toEqual([['item_after_duplicate', 3]]);
    // Thread 4 only waits for the circle: it is not named.
    expect(problemsOf({ items: [item(2, { after: [3] }), item(3, { after: [2] }), item(4, { after: [3] })] }))
      .toEqual([['item_after_cycle', 2], ['item_after_cycle', 3]]);
  });

  it('refuses a list for a workflow that takes none, and a missing or unfit workflow to run', () => {
    expect(problemsOf({ items: items() }, world(), 'one')).toEqual([['items_not_allowed', null]]);
    const without = world();
    delete without.workflows['merge-fix'];
    expect(problemsOf({ items: items() }, without)).toEqual([['workflow_not_found', null]]);
    const unfit = world();
    unfit.workflows['merge-fix'] = childToml('merge-fix', 'fix').replace('kind = "request"', 'kind = "none"');
    expect(problemsOf({ items: items() }, unfit)).toEqual([['workflow_broken', null]]);
  });

  it('refuses a snapshot over the size limit', () => {
    const many = Array.from({ length: 50 }, (_v, i) => item(i + 2, { request: 'x'.repeat(100_000) }));
    expect(problemsOf({ items: many })).toEqual([['too_large', null]]);
  });

  it.each<[string, (snapshot: any) => void]>([
    ['without its batch', (s) => { delete s.batch; }],
    ['without the fix workflow', (s) => { delete s.batch.fix; }],
    ['without items', (s) => { s.batch.items = []; }],
    ['with a circle', (s) => { s.batch.items[0].after = [3]; }],
    ['with a skill of the child gone', (s) => { delete s.skills.work; }],
    ['with a child that writes without a confirmation', (s) => { s.batch.child.steps[0].confirm = false; }],
    ['with a step of an unknown kind in the child', (s) => { s.batch.child.steps[0].kind = 'mystery'; }],
    ['with a threads step in the child', (s) => { s.batch.child.steps = [s.steps[0]]; }],
    ['with outside text on a trusted item', (s) => { s.batch.items[0].external = { title: 'a', description: 'b' }; }],
    ['with no threads step', (s) => { s.steps = [{ ...s.steps[1], after: [] }]; }],
  ])('is not read back %s', (_name, edit) => {
    const snapshot = JSON.parse(JSON.stringify(built()));
    edit(snapshot);
    expect(() => parseRunSnapshot(JSON.stringify(snapshot))).toThrow('Invalid run snapshot');
  });
});
