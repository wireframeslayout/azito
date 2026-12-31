import { createHash } from 'node:crypto';
import type { SqliteDatabase } from '../../../../shared/db/Database';
import type { RunRef } from '../../../runs/Run';
import { SqliteRunRepository } from '../../../runs/SqliteRunRepository';
import { hashRunSnapshot, parseRunSnapshot } from '../../snapshot/fingerprint';
import type { SnapshotBatch, SnapshotStep, WorkflowRunSnapshot } from '../../snapshot/RunSnapshotContent';

/** Extra arguments of a profile, which nothing shown to a person may hold. */
export const SECRET_ARG = '--do-not-show';

const profile = {
  harness: 'claude' as const, model: null, effort: null, permissionMode: 'bypassPermissions' as const, extraArgs: [SECRET_ARG], id: 1, rev: 1,
};

function snapshotOf(steps: SnapshotStep[], batch?: SnapshotBatch): WorkflowRunSnapshot {
  const all = [...steps, ...(batch ? [...batch.child.steps, ...batch.fix.steps] : [])];
  const used = [...new Set(all.flatMap((s) => s.profiles))];
  return {
    format: 'steps/1',
    workflow: { name: 'w', layer: 'builtin', version: createHash('sha256').update('w').digest('hex'), label: 'The workflow' },
    steps,
    profiles: Object.fromEntries(used.map((name) => [name, profile])),
    skills: all.some((s) => s.kind === undefined || s.kind === 'agent') ? { sk: { layer: 'builtin', body: 'Do it', files: [] } } : {},
    modules: {},
    target: {
      server: {
        name: 'local', workingDirectory: '/work', branch: 'main', type: 'local', host: null, agentPort: null, sshHost: null,
        isolationIntent: false, distributeCode: false, distributionRepositoryId: null,
      },
      branches: { base: 'main', target: 'main', work: 'task/1' },
      task: { title: 't', description: '', workingDirectory: null, skipPr: false, selfReviewMaxAttempts: null },
      project: { sidekickPrompt: null },
      repository: null,
      secrets: { namesDigest: 'a'.repeat(64) },
    },
    ...(batch && { batch }),
  };
}

/** Makes an existing thread's current run a `steps` run with these steps. */
export function makeStepsRun(db: SqliteDatabase, taskId: number, steps: SnapshotStep[], batch?: SnapshotBatch): RunRef {
  const run = new SqliteRunRepository(db).current(taskId);
  const snapshot = JSON.stringify(snapshotOf(steps, batch));
  db.prepare("INSERT INTO run_snapshots (run_id, kind, content, fingerprint) VALUES (?, 'execution', ?, ?)")
    .run(run.runId, snapshot, hashRunSnapshot(parseRunSnapshot(snapshot)));
  db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
  return run;
}
