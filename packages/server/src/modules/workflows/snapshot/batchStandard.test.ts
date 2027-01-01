// The builtin `batch-standard` as a hub reads it: its definition and skills make a run snapshot, and a copy of the
// user's takes its place.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { resolveRoot } from '../../../shared/releaseInfo';
import type { ExecutionProfile } from '../../profiles/ExecutionProfile';
import { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import { snapshotSources } from '../start/snapshotSources';
import { WorkflowLoader } from '../WorkflowLoader';
import { buildRunSnapshot } from './buildRunSnapshot';
import { hashRunSnapshot, parseRunSnapshot } from './fingerprint';

const builtin = path.join(resolveRoot(), 'harness', 'workflows');
let user: string;
beforeEach(() => { user = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-batch-standard-')); });
afterEach(() => fs.rmSync(user, { recursive: true, force: true }));

const profile = {
  id: 1, name: 'std', harness: 'claude', model: null, effort: null, permissionMode: 'bypassPermissions', extraArgs: [], rev: 1,
} as unknown as ExecutionProfile;

function build() {
  const sources = snapshotSources({
    workflowLoader: new WorkflowLoader({ builtin, global: user }),
    profiles: { findByName: () => profile },
    sidekickLoader: new SidekickPackageLoader(undefined, path.join(user, 'sidekicks')),
  });
  const result = buildRunSnapshot({
    workflowName: 'batch-standard',
    projectId: 1,
    defaultProfile: 'std',
    batch: { items: [{ threadId: 2, title: 'a', request: 'do it', after: [], inputTrust: 'trusted', selfReviewMaxAttempts: null }] },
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
  }, sources);
  if (!result.ok) throw new Error(result.problems.map((found) => found.message).join('; '));
  return result.snapshot;
}

describe('builtin batch-standard workflow', () => {
  it('runs dev-standard three at once, then a review a person approves, then the push', () => {
    const snapshot = build();
    expect(snapshot.workflow).toMatchObject({ name: 'batch-standard', layer: 'builtin', label: 'まとめて進める' });
    expect(snapshot.steps).toMatchObject([
      { id: 'items', kind: 'threads', workflow: 'dev-standard' },
      { id: 'review', after: ['items'], skill: 'batch-review-default', conversation: 'new', writes: true, confirm: true },
      { id: 'push', after: ['review'], skill: 'pushing-default', verify: 'push' },
    ]);
    expect(snapshot.batch).toMatchObject({ maxParallel: 3, skipPr: true, child: { workflow: { name: 'dev-standard' } }, fix: { workflow: { name: 'merge-fix' } } });
    const review = snapshot.skills['batch-review-default'].body;
    expect(review).toContain('git diff {{project.defaultBranch}}...HEAD');
    expect(review).toContain('このレビューが足したコミット');
    // What is stored is read back as the same run.
    expect(hashRunSnapshot(parseRunSnapshot(JSON.stringify(snapshot)))).toBe(hashRunSnapshot(snapshot));
  });

  it('is taken from the user\'s layer once copied there, as another run', () => {
    const before = hashRunSnapshot(build());
    const text = fs.readFileSync(path.join(builtin, 'batch-standard.toml'), 'utf-8');
    fs.writeFileSync(path.join(user, 'batch-standard.toml'), text.replace('max_parallel = 3', 'max_parallel = 1'));
    const copy = build();
    expect(copy.workflow.layer).toBe('global');
    expect(copy.batch!.maxParallel).toBe(1);
    expect(hashRunSnapshot(copy)).not.toBe(before);
  });
});
