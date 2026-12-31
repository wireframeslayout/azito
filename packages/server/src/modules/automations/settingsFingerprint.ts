import { createHash } from 'crypto';
import type { AutomationTarget, AutomationTrigger } from '@azito/contract';
import type { RepositoryIdentity } from '../tasks/execution/targetDigests';
import { canonicalJson, runFingerprintContent } from '../workflows/snapshot/fingerprint';
import type { WorkflowRunSnapshot } from '../workflows/snapshot/RunSnapshotContent';

/**
 * What differs from one run of an automation to the next, and so is no part of what a person approves. Everything else a
 * run's fingerprint holds is in the settings' fingerprint, also what is added to it later.
 */
export const VARIES_BY_RUN = [
  'target.task.title', 'target.task.description', 'target.task.external',
  'target.branches.work', 'target.branches.baseCommit',
] as const;

export interface AutomationFingerprintSettings {
  trigger: AutomationTrigger;
  target: AutomationTarget;
  maxParallel: number;
  /** The repository whose issues are read, as it is now. */
  issueRepository: RepositoryIdentity | null;
}

function without(content: Record<string, unknown>, path: string): void {
  const keys = path.split('.');
  const last = keys.pop()!;
  const holder = keys.reduce<Record<string, unknown>>((at, key) => at[key] as Record<string, unknown>, content);
  delete holder[last];
}

/** An allowed author is who the number says: the name shown with it may change without anything being approved anew. */
function identities(target: AutomationTarget): unknown {
  if (target.kind !== 'issues') return target;
  return { ...target, allowedAuthors: target.allowedAuthors.map(({ login: _login, ...identity }) => identity) };
}

/**
 * The layer the workflow comes from is added: a run's fingerprint does not hold it, and the same text in another layer is
 * another person's to change.
 */
export function hashAutomationSettings(snapshot: WorkflowRunSnapshot, automation: AutomationFingerprintSettings): string {
  const run = structuredClone(runFingerprintContent(snapshot));
  for (const path of VARIES_BY_RUN) without(run, path);
  const held = { ...automation, target: identities(automation.target) };
  return createHash('sha256').update(canonicalJson({ format: 'automation-settings/1', run, layer: snapshot.workflow.layer, automation: held })).digest('hex');
}
