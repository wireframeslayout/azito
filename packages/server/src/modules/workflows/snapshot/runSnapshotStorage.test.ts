import { createHash } from 'crypto';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { applyMigrations } from '../../../shared/db/Database';
import type { ResolvedExecutionManifest } from '../../tasks/execution/ExecutionManifest';
import { buildExecutionSnapshot } from '../../tasks/execution/ExecutionSnapshot';

function legacyManifest(): ResolvedExecutionManifest {
  return {
    unit: null,
    server: {
      name: null,
      workingDirectory: null,
      branch: null,
      type: null,
      host: null,
      agentPort: null,
      sshHost: null,
      isolationIntent: false,
      distributeCode: false,
      distributionRepositoryId: null,
    },
    branches: { base: null, target: '', work: '' },
    task: {
      title: 'legacy',
      description: '',
      workingDirectory: null,
      skipPr: false,
      selfReviewMaxAttempts: null,
    },
    subagent: { review: null, implement: null },
    project: { sidekickPrompt: null },
    repository: null,
    secrets: { namesDigest: 'a'.repeat(64) },
    sidekicks: [],
    phases: [],
    respawn: null,
  };
}
import { SqliteTaskRepository } from '../../tasks/SqliteTaskRepository';
import { SqliteTaskTokenRepository } from '../../tasks/tokens/SqliteTaskTokenRepository';
import { SqliteRunRepository } from '../../runs/SqliteRunRepository';
import { hashRunSnapshot, parseRunSnapshot } from './fingerprint';
import type { RunTarget, WorkflowRunSnapshot } from './RunSnapshotContent';

function makeTarget(): RunTarget {
  return {
    server: {
      name: 'local',
      workingDirectory: '/work',
      branch: 'main',
      type: 'local',
      host: '127.0.0.1',
      agentPort: null,
      sshHost: null,
      isolationIntent: false,
      distributeCode: false,
      distributionRepositoryId: null,
    },
    branches: { base: 'main', target: 'main', work: 'task/1' },
    task: {
      title: 'Title',
      description: 'Description',
      workingDirectory: null,
      skipPr: false,
      selfReviewMaxAttempts: null,
    },
    project: { sidekickPrompt: null },
    repository: null,
    secrets: { namesDigest: 'a'.repeat(64) },
  };
}

function makeSnapshot(): WorkflowRunSnapshot {
  const script = 'echo hi\n';
  return {
    format: 'steps/1',
    workflow: { name: 'dev-standard', layer: 'builtin', version: 'v1', label: '開発の標準' },
    steps: [{
      id: 'plan',
      label: '計画',
      skill: 'planning-default',
      after: [],
      confirm: true,
      writes: false,
      conversation: 'run',
      profiles: ['default'],
    }],
    profiles: {
      default: {
        harness: 'claude',
        model: null,
        effort: null,
        permissionMode: 'bypassPermissions',
        extraArgs: [],
        id: 1,
        rev: 1,
      },
    },
    skills: {
      'planning-default': {
        layer: 'builtin',
        body: 'Plan',
        files: [{
          path: 'scripts/run.sh',
          content: script,
          executable: true,
          sha256: createHash('sha256').update(script).digest('hex'),
        }],
      },
    },
    modules: {},
    target: makeTarget(),
  };
}

function looksLikeLegacySnapshot(content: string): boolean {
  const parsed = JSON.parse(content) as Record<string, unknown>;
  return !('format' in parsed) && 'manifest' in parsed && 'sidekickBodies' in parsed && 'sourceRef' in parsed;
}

let db: Database.Database;
let taskId: number;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  const taskRepo = new SqliteTaskRepository(db, new SqliteTaskTokenRepository(db));
  taskId = taskRepo.create({ projectId: 1, title: 't', createdByKind: 'operator' } as Parameters<SqliteTaskRepository['create']>[0]);
  vi.spyOn(console, 'warn').mockImplementation(() => undefined);
});

afterEach(() => {
  db.close();
  vi.restoreAllMocks();
});

describe('storing a workflow run snapshot', () => {
  it('records it as kind = execution and reads it back through parseRunSnapshot', () => {
    const runs = new SqliteRunRepository(db);
    const run = runs.current(taskId);
    const snapshot = makeSnapshot();
    const fingerprint = hashRunSnapshot(snapshot);
    const content = JSON.stringify(snapshot);

    const first = runs.recordSnapshot(run, { fingerprint, content });
    expect(first).not.toBeNull();
    expect(runs.recordSnapshot(run, { fingerprint, content })).toBe(first);

    const rows = db.prepare('SELECT kind, content, fingerprint FROM run_snapshots WHERE run_id = ? ORDER BY id')
      .all(run.runId) as Array<{ kind: string; content: string; fingerprint: string }>;
    expect(rows).toEqual([{ kind: 'execution', content, fingerprint }]);
    expect(rows[0].kind).toBe('execution');

    const parsed = parseRunSnapshot(rows[0].content);
    expect(parsed).toEqual(snapshot);
    expect(hashRunSnapshot(parsed)).toBe(rows[0].fingerprint);

    const changed = makeSnapshot();
    changed.target.task.title = 'Changed';
    const second = runs.recordSnapshot(run, { fingerprint: hashRunSnapshot(changed), content: JSON.stringify(changed) });
    expect(second).not.toBe(first);
    expect((db.prepare('SELECT COUNT(*) AS n FROM run_snapshots WHERE run_id = ?').get(run.runId) as { n: number }).n).toBe(2);
  });

  it('keeps the new and old snapshot shapes apart so a legacy reader does not misread the new one', () => {
    const runs = new SqliteRunRepository(db);
    const run = runs.current(taskId);
    const legacy = buildExecutionSnapshot(legacyManifest(), 'issue:1', { findByName: () => null });
    const snapshot = makeSnapshot();
    const current = { fingerprint: hashRunSnapshot(snapshot), content: JSON.stringify(snapshot) };

    runs.recordSnapshot(run, legacy);
    runs.recordSnapshot(run, current);

    const rows = db.prepare('SELECT content FROM run_snapshots WHERE run_id = ? AND kind = ? ORDER BY id')
      .all(run.runId, 'execution') as Array<{ content: string }>;
    expect(rows).toHaveLength(2);

    expect(looksLikeLegacySnapshot(rows[0].content)).toBe(true);
    expect(looksLikeLegacySnapshot(rows[1].content)).toBe(false);
    expect(() => parseRunSnapshot(rows[0].content)).toThrow(/legacy execution manifest/);
    expect(parseRunSnapshot(rows[1].content)).toEqual(snapshot);
  });
});
