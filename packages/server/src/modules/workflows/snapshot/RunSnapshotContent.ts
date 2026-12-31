import type { Effort, ExecutionHarness, PermissionMode } from '@azito/contract';
import type { WorkflowConversation, WorkflowLayer, WorkflowVerifyKind } from '../Workflow';

export const RUN_SNAPSHOT_FORMAT = 'steps/1' as const;

/** A skill's total content (body plus files) may be this many bytes at most. */
export const MAX_SKILL_SNAPSHOT_BYTES = 1024 * 1024;
/** A skill may carry this many files (scripts/ and references/ together) at most. */
export const MAX_SKILL_SNAPSHOT_FILES = 200;
/** The whole snapshot, serialized as UTF-8 JSON, may be this many bytes at most. */
export const MAX_RUN_SNAPSHOT_BYTES = 4 * 1024 * 1024;

interface SnapshotStepBase {
  id: string;
  label: string;
  after: string[];
  confirm: boolean;
  when?: Record<string, string>;
  profiles: string[];
  onFail?: string;
  maxRetries?: number;
}

export interface SnapshotAgentStep extends SnapshotStepBase {
  /** Absent means `agent`: the default stays omitted in new snapshots. */
  kind?: 'agent';
  skill: string;
  writes: boolean;
  conversation: WorkflowConversation;
  verify?: WorkflowVerifyKind;
}

export interface SnapshotEvaluateStep extends SnapshotStepBase {
  kind: 'evaluate';
  question: string;
  choices: string[];
}

export interface SnapshotThreadsStep extends SnapshotStepBase {
  kind: 'threads';
  workflow: string;
  writes: true;
}

export type SnapshotStep = SnapshotAgentStep | SnapshotEvaluateStep | SnapshotThreadsStep;

export interface SnapshotProfile {
  harness: ExecutionHarness;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  /**
   * Copied as-is because it is needed to launch the profile. Profiles are not expected to store keys here;
   * even if one does, its values must never be shown on a screen, written to logs or records, or put into errors.
   */
  extraArgs: string[];
  id: number;
  rev: number;
}

export interface SnapshotSkillFile {
  path: string;
  content: string;
  executable: boolean;
  sha256: string;
}

export interface SnapshotSkill {
  layer: string;
  body: string;
  files: SnapshotSkillFile[];
}

/** Same meaning as the matching fields of `ResolvedExecutionManifest`; secrets appear as digests only. */
export interface RunTarget {
  server: {
    name: string | null;
    workingDirectory: string | null;
    branch: string | null;
    type: string | null;
    host: string | null;
    agentPort: number | null;
    sshHost: string | null;
    isolationIntent: boolean;
    distributeCode: boolean;
    distributionRepositoryId: number | null;
  };
  branches: {
    base: string | null;
    target: string;
    work: string;
    /** The commit a new work branch starts from, in place of where `base` is when the worktree is made. */
    baseCommit?: string;
  };
  task: {
    title: string;
    description: string;
    workingDirectory: string | null;
    skipPr: boolean;
    selfReviewMaxAttempts: number | null;
    /** What someone outside wrote on the thread, as the person who started the run was shown it. Absent for a trusted one. */
    external?: { title: string; description: string };
  };
  /** The worktree of an earlier run this one goes on in. Absent when the run makes its own. */
  continues?: { path: string; branch: string };
  project: {
    sidekickPrompt: string | null;
  };
  repository: {
    id: number;
    provider: string;
    /** URL with credentials removed (`sanitizeDiscoveredRemoteUrl` form). */
    url: string;
    owner: string | null;
    repoName: string | null;
    tokenDigest: string;
  } | null;
  secrets: {
    namesDigest: string;
  };
}

export interface SnapshotWorkflowInfo {
  name: string;
  layer: WorkflowLayer;
  /** Raw TOML sha256 kept as a record; comments alone can change it, so it is not part of the fingerprint. */
  version: string;
  label: string;
}

/** A workflow another one runs. Its profiles, skills and modules are with those of the snapshot that holds it. */
export interface SnapshotWorkflowCopy {
  workflow: SnapshotWorkflowInfo;
  steps: SnapshotStep[];
}

/** What is made of a sub-thread that has work from before, as it was shown. */
export type SnapshotItemResume =
  /** Taken in already by a batch before: not run again. The fingerprint is the one it was done with. */
  | { kind: 'carry'; fromItemId: number; fingerprint: string; commit: string }
  /** Its work is only merged again: the run that did it, and the commit its worktree is at. */
  | { kind: 'merge'; childRunId: number; path: string; branch: string; head: string }
  /** Run in the worktree it has, with the number of files that were not committed there. */
  | { kind: 'continue'; path: string; branch: string; head: string; uncommittedFiles: number; lastRunId: number };

/** One sub-thread to be carried out. */
export interface SnapshotBatchItem {
  resume?: SnapshotItemResume;
  threadId: number;
  title: string;
  /** What its run is to do. */
  request: string;
  /** The sub-threads that have to be done first. */
  after: number[];
  inputTrust: 'trusted' | 'untrusted';
  selfReviewMaxAttempts: number | null;
  /** What someone outside wrote on the sub-thread: there exactly when it is `untrusted`. */
  external?: { title: string; description: string };
}

export interface SnapshotBatch {
  maxParallel: number;
  /** A sub-thread's run never opens a PR of its own. */
  skipPr: true;
  /** In the order they are started in, as far as `after` allows. */
  items: SnapshotBatchItem[];
  /** The workflow each item is run with. */
  child: SnapshotWorkflowCopy;
  /** Run once for an item whose merge conflicts. */
  fix: SnapshotWorkflowCopy;
  /**
   * There when the run goes on in the parent's worktree of before: the commit it was shown at, and the sub-threads of the
   * batch before that are left out.
   */
  resume?: { parentHead: string; excluded: number[] };
}

export interface WorkflowRunSnapshot {
  format: typeof RUN_SNAPSHOT_FORMAT;
  workflow: SnapshotWorkflowInfo;
  steps: SnapshotStep[];
  profiles: Record<string, SnapshotProfile>;
  skills: Record<string, SnapshotSkill>;
  modules: Record<string, string>;
  target: RunTarget;
  /** There exactly when a step is of kind `threads`. */
  batch?: SnapshotBatch;
}

const MODULE_REFERENCE = /\{\{module\.(\w+)\}\}/g;

/** Names of `{{module.<name>}}` references in a skill body, each once, in order of first use. */
export function moduleNamesIn(body: string): string[] {
  const names = new Set<string>();
  for (const match of body.matchAll(MODULE_REFERENCE)) names.add(match[1]);
  return [...names];
}
