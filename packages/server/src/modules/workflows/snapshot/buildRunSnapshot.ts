import { sanitizeDiscoveredRemoteUrl } from '../../../shared/sanitizeDiscoveredRemoteUrl';
import { batchProblems, childWorkflowProblem, MERGE_FIX_WORKFLOW } from '../batchRules';
import type { LoadedWorkflow } from '../WorkflowLoader';
import { SnapshotCollector } from './collectSteps';
import { parseRunSnapshot } from './fingerprint';
import {
  MAX_RUN_SNAPSHOT_BYTES,
  RUN_SNAPSHOT_FORMAT,
  type RunTarget,
  type SnapshotBatch,
  type SnapshotBatchItem,
  type SnapshotStep,
  type SnapshotWorkflowCopy,
  type SnapshotWorkflowInfo,
  type WorkflowRunSnapshot,
} from './RunSnapshotContent';
import type { RunSnapshotProblem, RunSnapshotProblemCode, RunSnapshotSources } from './snapshotSourceTypes';

export interface RunSnapshotInput {
  workflowName: string;
  projectId: number | null;
  defaultProfile: string;
  target: RunTarget;
  /** The sub-threads of a `many` workflow. `maxParallel` left out: as the definition says. */
  batch?: { items: SnapshotBatchItem[]; maxParallel?: number };
}

export type RunSnapshotResult = { ok: true; snapshot: WorkflowRunSnapshot } | { ok: false; problems: RunSnapshotProblem[] };

function addProblem(problems: RunSnapshotProblem[], seen: Set<string>, problem: RunSnapshotProblem): void {
  const key = `${problem.stepId ?? ''}\0${problem.code}\0${problem.name}\0${problem.message}`;
  if (seen.has(key)) return;
  seen.add(key);
  problems.push(problem);
}

function sortedRecord<T>(entries: Map<string, T>): Record<string, T> {
  return Object.fromEntries([...entries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) as Record<string, T>;
}

const workflowInfo = ({ workflow, layer, version }: LoadedWorkflow): SnapshotWorkflowInfo => (
  { name: workflow.name, layer, version, label: workflow.label }
);

/** A workflow the `threads` step runs, taken into the snapshot; null, with the reason reported, when it cannot be. */
function copyWorkflow(
  name: string, stepId: string, projectId: number | null, sources: RunSnapshotSources, collector: SnapshotCollector,
  report: (problem: RunSnapshotProblem) => void,
): SnapshotWorkflowCopy | null {
  const lookup = sources.workflow(name, projectId);
  if (lookup.kind === 'not_found') {
    report({ stepId, code: 'workflow_not_found', name, message: `Workflow "${name}" was not found` });
    return null;
  }
  const why = lookup.kind === 'broken' ? `is broken: ${lookup.problem.reason}` : childWorkflowProblem(lookup.loaded.workflow);
  if (lookup.kind === 'broken' || why !== null) {
    report({ stepId, code: 'workflow_broken', name, message: `Workflow "${name}" ${why}` });
    return null;
  }
  const steps = collector.add(lookup.loaded.workflow.steps, (problem) => report({
    ...problem, stepId, message: `Workflow "${name}", step "${problem.stepId}": ${problem.message}`,
  }));
  return { workflow: workflowInfo(lookup.loaded), steps };
}

/** What the `threads` step of the workflow needs; undefined for a workflow without one. */
function buildBatch(
  { workflow }: LoadedWorkflow, input: RunSnapshotInput, sources: RunSnapshotSources, collector: SnapshotCollector,
  report: (problem: RunSnapshotProblem) => void,
): SnapshotBatch | undefined {
  const step = workflow.steps.find((candidate) => candidate.kind === 'threads');
  const refuse = (code: RunSnapshotProblemCode, message: string, threadId?: number): void => report({
    stepId: step?.id ?? null, code, name: workflow.name, message, ...(threadId !== undefined && { threadId }),
  });
  if (step === undefined) {
    if (input.batch) refuse('items_not_allowed', `Workflow "${workflow.name}" does not take a list of sub-threads`);
    return undefined;
  }
  const items = input.batch?.items ?? [];
  const maxParallel = input.batch?.maxParallel ?? workflow.run.maxParallel;
  for (const found of batchProblems(items, maxParallel)) refuse(found.code, found.message, found.threadId ?? undefined);
  const child = copyWorkflow(step.workflow, step.id, input.projectId, sources, collector, report);
  const fix = copyWorkflow(MERGE_FIX_WORKFLOW, step.id, input.projectId, sources, collector, report);
  return child && fix ? { maxParallel, skipPr: true, items: structuredClone(items), child, fix } : undefined;
}

export function buildRunSnapshot(input: RunSnapshotInput, sources: RunSnapshotSources): RunSnapshotResult {
  const target = structuredClone(input.target);
  let targetProblem: RunSnapshotProblem | null = null;
  if (target.repository !== null) {
    const url = sanitizeDiscoveredRemoteUrl(target.repository.url);
    if (url === null) {
      targetProblem = {
        stepId: null,
        code: 'target_invalid',
        name: input.workflowName,
        message: 'Repository URL is not a valid URL',
      };
    } else {
      target.repository.url = url;
    }
  }

  const lookup = sources.workflow(input.workflowName, input.projectId);
  if (lookup.kind === 'not_found') {
    return {
      ok: false,
      problems: [
        { stepId: null, code: 'workflow_not_found', name: input.workflowName, message: `Workflow "${input.workflowName}" was not found` },
        ...(targetProblem === null ? [] : [targetProblem]),
      ],
    };
  }
  if (lookup.kind === 'broken') {
    return {
      ok: false,
      problems: [
        {
          stepId: null,
          code: 'workflow_broken',
          name: input.workflowName,
          message: `Workflow "${input.workflowName}" is broken: ${lookup.problem.reason}`,
        },
        ...(targetProblem === null ? [] : [targetProblem]),
      ],
    };
  }

  const loaded = lookup.loaded;
  const problems: RunSnapshotProblem[] = [];
  const seen = new Set<string>();
  const report = (problem: RunSnapshotProblem): void => addProblem(problems, seen, problem);
  if (targetProblem !== null) report(targetProblem);
  const collector = new SnapshotCollector(sources, input.defaultProfile);
  const steps: SnapshotStep[] = collector.add(loaded.workflow.steps, report);
  const batch = buildBatch(loaded, input, sources, collector, report);

  if (problems.length > 0) return { ok: false, problems };

  const snapshot: WorkflowRunSnapshot = {
    format: RUN_SNAPSHOT_FORMAT,
    workflow: workflowInfo(loaded),
    steps,
    profiles: sortedRecord(collector.profiles),
    skills: sortedRecord(collector.skills),
    modules: sortedRecord(collector.modules),
    target,
    ...(batch && { batch }),
  };

  const serialized = JSON.stringify(snapshot);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_RUN_SNAPSHOT_BYTES) {
    return {
      ok: false,
      problems: [{
        stepId: null,
        code: 'too_large',
        name: loaded.workflow.name,
        message: `Snapshot is over the ${MAX_RUN_SNAPSHOT_BYTES} byte limit`,
      }],
    };
  }
  return { ok: true, snapshot: parseRunSnapshot(serialized) };
}
