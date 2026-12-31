import type { WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';
import { buildRunSnapshot } from '../snapshot/buildRunSnapshot';
import type { RunTarget, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import { stepViews } from './previewView';
import type { StartProblem } from './problems';
import { inputPolicyProblem, resolveRunTarget, type RunSubject, type RunTargetDeps } from './resolveRunTarget';
import { snapshotSources, type SnapshotSourceDeps } from './snapshotSources';
import { unsupportedProblems } from './unsupportedProblems';

export interface DescribedRun {
  target: RunTarget;
  uncommittedFiles: number | null;
  secretNames: string[];
  /** Why it cannot work where it was asked to. */
  placeProblems: StartProblem[];
  /** Why what it would be made of cannot be run there. */
  contentProblems: StartProblem[];
  /** Null when not all of it could be read. */
  snapshot: WorkflowRunSnapshot | null;
  workflow: WorkflowRunPreview['workflow'];
  steps: WorkflowRunPreview['steps'];
}

/** What a run of a workflow would be, apart from what the state of the thread it is started on says. */
export async function describeRun(
  task: RunSubject, request: WorkflowRunRequest, deps: RunTargetDeps & SnapshotSourceDeps,
): Promise<DescribedRun> {
  const sources = snapshotSources(deps);
  const { target, uncommittedFiles, secretNames, problems: placeProblems } = await resolveRunTarget(task, request, deps);
  const result = buildRunSnapshot(
    { workflowName: request.workflow, projectId: task.projectId, defaultProfile: request.defaultProfile, target }, sources,
  );
  const policy = inputPolicyProblem(task, target.server.name, target.task.external, deps.projectServerRepo);
  const contentProblems = [
    ...(policy ? [policy] : []),
    ...(result.ok
      ? unsupportedProblems(result.snapshot, task.id, placeProblems)
      : result.problems.map(({ stepId, code, name, message }) => ({ stepId, code, message, detail: name }))),
  ];
  const lookup = sources.workflow(request.workflow, task.projectId);
  const loaded = lookup.kind === 'found' ? lookup.loaded : null;
  return {
    target,
    uncommittedFiles,
    secretNames,
    placeProblems,
    contentProblems,
    snapshot: result.ok ? result.snapshot : null,
    workflow: loaded ? { name: loaded.workflow.name, label: loaded.workflow.label, layer: loaded.layer } : null,
    steps: loaded ? stepViews(loaded, request.defaultProfile, sources) : [],
  };
}
