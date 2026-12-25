/** One run of one task. Whatever a started operation writes goes to the run it was started for, not to the newest one. */
export interface RunRef {
  readonly taskId: number;
  readonly runId: number;
}

/** Why a run was closed. A closed list: the database and the API contract hold the same one. */
export const RUN_END_REASONS = ['superseded'] as const;
export type RunEndReason = (typeof RUN_END_REASONS)[number];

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
