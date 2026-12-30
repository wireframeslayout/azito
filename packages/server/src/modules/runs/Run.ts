/** One run of one task. Whatever a started operation writes goes to the run it was started for, not to the newest one. */
export interface RunRef {
  readonly taskId: number;
  readonly runId: number;
}

/** Why a run was closed. A closed list: the database and the API contract hold the same one. */
export const RUN_END_REASONS = ['superseded', 'withdrawn'] as const;
export type RunEndReason = (typeof RUN_END_REASONS)[number];

/** Which execution system carries a run out: the one of today (`legacy`), or the one made next (`steps`). Fixed when the run is made. */
export const RUN_ENGINES = ['legacy', 'steps'] as const;
export type RunEngine = (typeof RUN_ENGINES)[number];

/** Where a run is actually carried out, known when it starts. */
export interface RunPlacement {
  unitId: number | null;
  serverName: string | null;
}

/** The unchanging record of what a run was approved for or started with. */
export interface RunSnapshot {
  /** `hashExecutionManifest` of its content: what an approval names. */
  fingerprint: string;
  content: string;
}

/** What the workflow runs of a task hold, which nothing else is to take over, remove or work beside. */
export interface StepsHold {
  /** How many of their partners are not known to have stopped. */
  unstopped: number;
  /**
   * The worktree last made for the task, when a workflow run made it or went on in it. `branch` null: its making was not
   * written down to the end, and `plannedBranch` is what it was to be made on.
   */
  worktree: { path: string; branch: string | null; plannedBranch: string | null; serverName: string } | null;
  /** The branches they worked on. */
  branches: string[];
}

/** A run as `GET /api/tasks/:id/runs` lists it. */
export interface RunSummary {
  id: number;
  taskId: number;
  number: number;
  status: string;
  engine: RunEngine;
  currentPhase: string | null;
  unitId: number | null;
  serverName: string | null;
  baseBranch: string | null;
  worktreePath: string | null;
  worktreeBranch: string | null;
  agentSessionId: string | null;
  prUrl: string | null;
  pendingQuestions: string | null;
  migrated: boolean;
  startedAt: string;
  endedAt: string | null;
  endReason: RunEndReason | null;
  createdAt: string;
}
