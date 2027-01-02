import type { WorkflowRunPreview } from '@azito/contract';
import { sanitizeDiscoveredRemoteUrl } from '../../../shared/sanitizeDiscoveredRemoteUrl';
import type { RunSnapshotSources } from '../snapshot/snapshotSourceTypes';
import type { RunTarget, SnapshotBatchItem } from '../snapshot/RunSnapshotContent';
import { MERGE_FIX_WORKFLOW } from '../batchRules';
import { writesFiles } from '../steps/stepKinds';
import { stepKindRule } from '../stepKindRules';
import type { LoadedWorkflow } from '../WorkflowLoader';

/** The steps as they are shown: of the definition, so that they are there also when the run cannot be started. */
export function stepViews(
  { workflow }: LoadedWorkflow, defaultProfile: string, sources: Pick<RunSnapshotSources, 'profile'>,
): WorkflowRunPreview['steps'] {
  return workflow.steps.map((step) => {
    const rule = stepKindRule(step.kind)!;
    const content = rule.toSnapshot(step, defaultProfile);
    return {
      id: content.id,
      label: content.label,
      kind: content.kind ?? 'agent',
      after: content.after,
      when: content.when,
      skill: rule.skillName(step),
      ...(content.kind === 'evaluate' && { question: content.question, choices: content.choices }),
      ...(content.kind === 'threads' && { workflow: content.workflow }),
      // Its extra arguments are never shown: they are not to hold keys, and may.
      profiles: rule.profileNames(step, defaultProfile).map((name) => {
        const profile = sources.profile(name);
        return {
          name,
          harness: profile?.harness ?? null,
          model: profile?.model ?? null,
          effort: profile?.effort ?? null,
          permissionMode: profile?.permissionMode ?? null,
        };
      }),
      writes: writesFiles(content),
      confirm: content.confirm,
      conversation: rule.conversation(step),
      onFail: content.onFail,
      maxRetries: content.maxRetries,
    };
  });
}

/** Whether the workflow has a step whose push the hub checks: only by one does a run make a PR that can be said of. */
export const hasPushStep = ({ workflow }: LoadedWorkflow): boolean => (
  workflow.steps.some((each) => 'verify' in each && each.verify === 'push')
);

/** What the `threads` step of the workflow would carry out; undefined for a workflow without one. */
export function batchView(
  loaded: LoadedWorkflow,
  { items, maxParallel, defaultProfile, projectId }: {
    items: readonly SnapshotBatchItem[]; maxParallel: number | undefined; defaultProfile: string; projectId: number | null;
  },
  sources: Pick<RunSnapshotSources, 'profile' | 'workflow'>,
): WorkflowRunPreview['batch'] {
  const { workflow } = loaded;
  const step = workflow.steps.find((candidate) => candidate.kind === 'threads');
  if (step === undefined) return undefined;
  const copy = (name: string) => {
    const found = sources.workflow(name, projectId);
    if (found.kind !== 'found') return null;
    const { loaded } = found;
    return { name, label: loaded.workflow.label, layer: loaded.layer, steps: stepViews(loaded, defaultProfile, sources) };
  };
  return {
    maxParallel: maxParallel ?? workflow.run.maxParallel,
    pushes: hasPushStep(loaded),
    // What is made of work from before is filled in once the sub-threads are read (`resumeBatch`).
    items: items.map(({ threadId, title, request, after, external }) => (
      { threadId, title, request, after, external: external ?? null, resume: null }
    )),
    previous: [],
    workflow: copy(step.workflow),
    fix: copy(MERGE_FIX_WORKFLOW),
  };
}

/** `hasPullRequest`: a PR of the branch a run goes on in is on record. */
export function targetView(
  target: RunTarget, uncommittedFiles: number | null, taskSkipPr = target.task.skipPr, hasPullRequest = false,
): WorkflowRunPreview['target'] {
  const { repository, continues } = target;
  return {
    serverName: target.server.name,
    workingDirectory: target.task.workingDirectory ?? target.server.workingDirectory,
    baseBranch: target.branches.base,
    targetBranch: target.branches.target || null,
    workBranch: target.branches.work || null,
    taskSkipPr,
    skipPr: target.task.skipPr,
    continues: continues && uncommittedFiles !== null ? { ...continues, uncommittedFiles, hasPullRequest } : null,
    repository: repository && {
      provider: repository.provider,
      url: sanitizeDiscoveredRemoteUrl(repository.url),
      owner: repository.owner,
      repoName: repository.repoName,
    },
  };
}
