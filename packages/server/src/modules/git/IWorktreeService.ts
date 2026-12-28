export type { WorktreeEntry } from './parseWorktreePorcelain';
import type { PlannedPlace } from './plannedWorktree';
import type { WorktreeEntry } from './parseWorktreePorcelain';

export interface WorktreeInfo {
  path: string;
  branch: string;
  /** Where the previous folder of this task was moved, because it held uncommitted changes. */
  keptAside?: string;
}

export interface RecordedWorktree {
  path: string | null | undefined;
  branch: string | null | undefined;
}

export interface IWorktreeService {
  /** `recorded` is what the task's record says it already has: the only folder and branch that may be replaced. */
  create(workingDir: string, taskId: number, taskSlug: string, baseBranch: string, branchName: string | undefined, recorded: RecordedWorktree): Promise<WorktreeInfo>;
  list(workingDir: string): Promise<WorktreeEntry[]>;
  /** Where `create` makes a new worktree of the task. */
  plannedPath(workingDir: string, taskId: number): Promise<string>;
  /** What is where a worktree of `branch` was about to be made; rejects, touching nothing, when it is something else. */
  takeUpPlanned(workingDir: string, worktreePath: string, branch: string): Promise<PlannedPlace>;
  exists(worktreePath: string): Promise<boolean>;
  remove(workingDir: string, worktreePath: string): Promise<void>;
  getBranch(worktreePath: string): Promise<string | null>;
  getDiff(worktreePath: string, baseBranch: string): Promise<string | null>;
}
