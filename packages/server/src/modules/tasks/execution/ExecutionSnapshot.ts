import type { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import type { RunRef, RunSnapshot } from '../../runs/Run';
import type { ITaskRepository } from '../Task';
import { hashExecutionManifest, type ResolvedExecutionManifest } from './ExecutionManifest';

/**
 * What a run is approved for and started with, as it was at that moment: the resolved manifest (instructions, settings,
 * place; secrets appear as digests only), the text of each phase's Sidekick, and the issue the task points at. An
 * execution does not read the issue: what it works from is the description imported from it, which the manifest holds.
 */
export function buildExecutionSnapshot(
  manifest: ResolvedExecutionManifest,
  sourceRef: string | null,
  sidekickLoader: Pick<SidekickPackageLoader, 'findByName'>,
): RunSnapshot {
  const sidekickBodies = manifest.sidekicks.map(({ phase, name }) => ({
    phase,
    name,
    body: name === null ? null : sidekickLoader.findByName(name)?.body ?? null,
  }));
  return { fingerprint: hashExecutionManifest(manifest), content: JSON.stringify({ sourceRef, manifest, sidekickBodies }) };
}

/** Ties an approval to the run it was given for: the content approved is kept as the run's approved snapshot. */
export function recordApprovedSnapshot(
  taskRepo: Pick<ITaskRepository, 'recordSnapshot' | 'approveSnapshot'>,
  run: RunRef,
  snapshot: RunSnapshot,
): void {
  const snapshotId = taskRepo.recordSnapshot(run, snapshot);
  if (snapshotId !== null) taskRepo.approveSnapshot(run, snapshotId);
}
