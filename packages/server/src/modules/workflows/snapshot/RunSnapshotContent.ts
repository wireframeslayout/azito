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
  /** What carries the step out; absent means `agent`. The agent default stays omitted in new snapshots. */
  kind?: string;
  label: string;
  skill?: string;
  after: string[];
  confirm: boolean;
  writes?: boolean;
  conversation?: WorkflowConversation;
  profiles?: string[];
  onFail?: string;
  maxRetries?: number;
  verify?: WorkflowVerifyKind;
}

export interface SnapshotAgentStep extends SnapshotStep {
  kind?: 'agent';
  skill: string;
}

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

export interface WorkflowRunSnapshot {
  format: typeof RUN_SNAPSHOT_FORMAT;
  workflow: {
    name: string;
    layer: WorkflowLayer;
    /** Raw TOML sha256 kept as a record; comments alone can change it, so it is not part of the fingerprint. */
    version: string;
    label: string;
  };
  steps: SnapshotStep[];
  profiles: Record<string, SnapshotProfile>;
  skills: Record<string, SnapshotSkill>;
  modules: Record<string, string>;
  target: RunTarget;
}

const MODULE_REFERENCE = /\{\{module\.(\w+)\}\}/g;

/** Names of `{{module.<name>}}` references in a skill body, each once, in order of first use. */
export function moduleNamesIn(body: string): string[] {
  const names = new Set<string>();
  for (const match of body.matchAll(MODULE_REFERENCE)) names.add(match[1]);
  return [...names];
}
