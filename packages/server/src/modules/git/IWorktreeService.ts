import type { KeptReason } from './keptReason';
export type { WorktreeEntry } from './parseWorktreePorcelain';
import type { PlannedPlace } from './plannedWorktree';
import type { WorktreeEntry } from './parseWorktreePorcelain';

export interface WorktreeInfo {
  path: string;
  branch: string;
  /** The branch did not exist before: this creation made it. */
  madeBranch: boolean;
  /** Where the previous folder of this task was moved, because it held uncommitted changes. */
  keptAside?: string;
}

export interface RecordedWorktree {
  path: string | null | undefined;
  branch: string | null | undefined;
}

/** What is not done on the way to a new worktree. */
export interface WorktreeRules {
  /** Branches that are not deleted and made again, whatever they hold. */
  keptBranches: readonly string[];
  /** Never a branch that is checked out somewhere else (`--force`). */
  exclusive: boolean;
}

export interface IWorktreeService {
  /**
   * Removes a worktree that holds nothing not committed, and no commit a branch does not; its branch stays. Resolves
   * with why it was left where it is, or null when it is gone.
   * `branchStays`: the caller never drops the branch, so commits its record holds are not lost with the worktree.
   */
  removeIfClean(workingDir: string, worktreePath: string, branchStays: boolean): Promise<KeptReason | null>;
  /**
   * Takes a worktree whose folder is gone out of git's list. `present`: there is something at the path, and nothing was
   * done.
   */
  forgetMissing(workingDir: string, worktreePath: string): Promise<'gone' | 'present'>;
  /** `recorded` is what the task's record says it already has: the only folder and branch that may be replaced. */
  create(workingDir: string, taskId: number, taskSlug: string, baseBranch: string, branchName: string | undefined, recorded: RecordedWorktree, rules?: WorktreeRules): Promise<WorktreeInfo>;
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
