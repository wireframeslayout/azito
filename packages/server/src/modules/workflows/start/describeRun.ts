import type { WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';
import { buildRunSnapshot } from '../snapshot/buildRunSnapshot';
import type { RunTarget, SnapshotBatchItem, WorkflowRunSnapshot } from '../snapshot/RunSnapshotContent';
import type { LoadedWorkflow } from '../WorkflowLoader';
import { batchView, hasPushStep, stepViews } from './previewView';
import { problem, type StartProblem } from './problems';
import { inputPolicyProblem, resolveRunTarget, type RunSubject, type RunTargetDeps } from './resolveRunTarget';
import { snapshotSources, type SnapshotSourceDeps } from './snapshotSources';
import { unsupportedProblems } from './unsupportedProblems';

/** The sub-threads asked for, looked at on the server the run would work on. */
export type AskedItems = (serverName: string | null) => { items: SnapshotBatchItem[]; problems: StartProblem[] };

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
  /** The workflow has a step that pushes. */
  pushes: boolean;
  /** Of a `many` workflow. */
  batch: WorkflowRunPreview['batch'];
}

/** Why the workflow as defined cannot be started by itself here, whatever it is asked to do. */
function definitionProblems({ workflow }: LoadedWorkflow): StartProblem[] {
  return workflow.standalone
    ? []
    : [problem('workflow_not_standalone', `Workflow "${workflow.name}" is run by other workflows only`, workflow.name)];
}

/** What a run of a workflow would be, apart from what the state of the thread it is started on says. */
export async function describeRun(
  task: RunSubject, request: WorkflowRunRequest, deps: RunTargetDeps & SnapshotSourceDeps, askedItems?: AskedItems,
): Promise<DescribedRun> {
  const sources = snapshotSources(deps);
  const { target, uncommittedFiles, secretNames, problems: placeProblems } = await resolveRunTarget(task, request, deps);
  const { workflow, defaultProfile, maxParallel } = request;
  const batch = askedItems?.(target.server.name);
  const result = buildRunSnapshot({
    workflowName: workflow, projectId: task.projectId, defaultProfile, target,
    ...(batch && { batch: { items: batch.items, maxParallel } }),
  }, sources);
  const lookup = sources.workflow(workflow, task.projectId);
  const loaded = lookup.kind === 'found' ? lookup.loaded : null;
  const policy = inputPolicyProblem(task, target.server.name, target.task.external, deps.projectServerRepo);
  const ofDefinition = loaded ? definitionProblems(loaded) : [];
  const ofSnapshot = result.ok
    ? unsupportedProblems(result.snapshot, task.id, [...placeProblems, ...ofDefinition])
    : result.problems
      .map(({ stepId, code, name, message, threadId }) => ({ stepId, code, message, detail: name, ...(threadId !== undefined && { threadId }) }));
  return {
    target,
    uncommittedFiles,
    secretNames,
    placeProblems,
    contentProblems: [...(batch?.problems ?? []), ...(policy ? [policy] : []), ...ofDefinition, ...ofSnapshot],
    snapshot: result.ok ? result.snapshot : null,
    workflow: loaded ? { name: loaded.workflow.name, label: loaded.workflow.label, layer: loaded.layer } : null,
    steps: loaded ? stepViews(loaded, defaultProfile, sources) : [],
    pushes: loaded !== null && hasPushStep(loaded),
    batch: loaded ? batchView(loaded, { items: batch?.items ?? [], maxParallel, defaultProfile, projectId: task.projectId }, sources) : undefined,
  };
}
