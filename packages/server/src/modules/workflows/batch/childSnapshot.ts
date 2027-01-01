import { createHash } from 'crypto';
import { canonicalJson } from '../snapshot/fingerprint';
import {
  moduleNamesIn, type RunTarget, type SnapshotBatchItem, type SnapshotWorkflowCopy, type WorkflowRunSnapshot,
} from '../snapshot/RunSnapshotContent';
import { stepKindRule } from '../stepKindRules';

/** Where the run of an item starts from. */
export type ChildPlace =
  /** A new work branch from a commit of the parent's. */
  | { base: string; baseCommit: string }
  /** The worktree the attempt before left. */
  | { base: string; continues: { path: string; branch: string } };

function pick<T>(from: Record<string, T>, names: ReadonlySet<string>): Record<string, T> {
  return Object.fromEntries(Object.entries(from).filter(([name]) => names.has(name)));
}

/** What the item's workflow uses of what the parent's snapshot holds: a snapshot carries nothing it does not use. */
function contentOf(parent: WorkflowRunSnapshot, copy: SnapshotWorkflowCopy) {
  const steps = copy.steps.map((step) => ({ step, rule: stepKindRule(step.kind)! }));
  const skills = pick(parent.skills, new Set(steps.flatMap(({ step, rule }) => rule.skillName(step) ?? [])));
  const texts = [...Object.values(skills).map((skill) => skill.body), ...steps.flatMap(({ step, rule }) => rule.ownText(step) ?? [])];
  return {
    workflow: copy.workflow,
    steps: copy.steps,
    profiles: pick(parent.profiles, new Set(steps.flatMap(({ step, rule }) => rule.snapshotProfiles(step)))),
    skills,
    modules: pick(parent.modules, new Set(texts.flatMap(moduleNamesIn))),
  };
}

/** What an item was to be carried out with, as one value to compare. */
export function itemFingerprint(parent: WorkflowRunSnapshot, item: SnapshotBatchItem): string {
  const content = contentOf(parent, parent.batch!.child);
  return createHash('sha256').update(canonicalJson({ request: item.request, external: item.external, ...content })).digest('hex');
}

/** The snapshot of an item's run, from the parent's alone: no definition is read again. */
export function childSnapshot(
  parent: WorkflowRunSnapshot, item: SnapshotBatchItem, place: ChildPlace,
  { copy, request }: { copy: SnapshotWorkflowCopy; request: string },
): WorkflowRunSnapshot {
  const { server, task, repository, secrets, project } = parent.target;
  const target: RunTarget = {
    server,
    project,
    repository,
    secrets,
    branches: { base: place.base, target: place.base, work: '', ...('baseCommit' in place && { baseCommit: place.baseCommit }) },
    task: {
      title: item.title,
      description: request,
      workingDirectory: task.workingDirectory,
      skipPr: parent.batch!.skipPr,
      selfReviewMaxAttempts: item.selfReviewMaxAttempts,
      ...(item.external && { external: item.external }),
    },
    ...('continues' in place && { continues: place.continues }),
  };
  return { format: parent.format, ...contentOf(parent, copy), target };
}
