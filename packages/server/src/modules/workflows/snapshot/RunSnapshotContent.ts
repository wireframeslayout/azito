import type { Effort, ExecutionHarness, PermissionMode } from '@azito/contract';
import type { WorkflowConversation, WorkflowLayer, WorkflowVerifyKind } from '../Workflow';

export const RUN_SNAPSHOT_FORMAT = 'steps/1' as const;

/** A skill's total content (body plus files) may be this many bytes at most. */
export const MAX_SKILL_SNAPSHOT_BYTES = 1024 * 1024;
/** A skill may carry this many files (scripts/ and references/ together) at most. */
export const MAX_SKILL_SNAPSHOT_FILES = 200;
/** The whole snapshot, serialized as UTF-8 JSON, may be this many bytes at most. */
export const MAX_RUN_SNAPSHOT_BYTES = 4 * 1024 * 1024;

export interface SnapshotStep {
  id: string;
  label: string;
  skill: string;
  after: string[];
  confirm: boolean;
  writes: boolean;
  conversation: WorkflowConversation;
  profiles: string[];
  onFail?: string;
  maxRetries?: number;
  verify?: WorkflowVerifyKind;
}

export interface SnapshotProfile {
  harness: ExecutionHarness;
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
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
  };
  task: {
    title: string;
    description: string;
    workingDirectory: string | null;
    skipPr: boolean;
    selfReviewMaxAttempts: number | null;
  };
  project: {
    sidekickPrompt: string | null;
  };
  repository: {
    id: number;
    provider: string;
    url: string;
    owner: string | null;
    repoName: string | null;
    tokenDigest: string;
  } | null;
  secrets: {
    namesDigest: string;
  };
}

export interface WorkflowRunSnapshot {
  format: typeof RUN_SNAPSHOT_FORMAT;
  workflow: { name: string; layer: WorkflowLayer; version: string; label: string };
  steps: SnapshotStep[];
  profiles: Record<string, SnapshotProfile>;
  skills: Record<string, SnapshotSkill>;
  modules: Record<string, string>;
  target: RunTarget;
}
