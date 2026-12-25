import type { ProjectDetail } from '../../projects/Project';
import type { ProjectServer } from '../../projects/ProjectServer';
import type { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import type { Task } from '../Task';

/** What a launch was resolved from, for the first instruction of the run. */
export interface FirstPhaseSources {
  task: Task;
  project: ProjectDetail | null;
  projectServer: ProjectServer | null | undefined;
  sidekicks: SidekickPackageLoader;
}

/**
 * The task the first instruction is written from: what was asked for as the launch read it (and was checked), and what the run
 * has made since (its worktree branch, its plan) as it is now.
 */
export function launchedTask(current: Task, launched: Task): Task {
  const { title, description, branch, targetBranch, skipPr, workingDirectory, reviewSubagent, implementSubagent } = launched;
  return {
    ...current,
    title, description, branch, targetBranch, skipPr, workingDirectory, reviewSubagent, implementSubagent,
    baseBranch: launched.baseBranch ?? current.baseBranch,
  };
}
