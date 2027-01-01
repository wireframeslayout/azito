// The rules of a `threads` step that the definition check, the start and the read-back of a run snapshot share. No side
// effects.
import { stepKindRule } from './stepKindRules';
import { checkStepRules, type StepRuleIssue } from './stepRules';
import { enumerateRoutes } from './workflowRoutes';
import type { Workflow, WorkflowStep } from './Workflow';
import type { SnapshotStep } from './snapshot/RunSnapshotContent';

/** The built-in or overriding workflow that is run once for a sub-thread whose merge conflicts. */
export const MERGE_FIX_WORKFLOW = 'merge-fix';
export const MAX_BATCH_ITEMS = 50;
export const MAX_BATCH_PARALLEL = 3;

/** Why the steps cannot be run once for each sub-thread, or null. They are held to the rules of any workflow. */
export function childStepsProblem(steps: readonly (WorkflowStep | SnapshotStep)[]): string | null {
  if (steps.some((step) => step.kind === 'threads')) return 'has a threads step: there is one level only';
  // Only a snapshot can name one: a definition of an unknown kind is not read.
  if (steps.some((step) => stepKindRule(step.kind) === undefined)) return 'has a step of an unknown kind';
  const issues = stepRuleIssues(steps, false);
  return issues.length === 0 ? null : `breaks the step rules: ${describeIssues(issues)}`;
}

const describeIssues = (issues: readonly StepRuleIssue[]): string => issues.map((issue) => `${issue.path.join('.')}: ${issue.message}`).join('; ');

/** The step rules over steps that have been read; `confirmed` is `childConfirms` of the workflow a `threads` step runs. */
export function stepRuleIssues(steps: readonly (WorkflowStep | SnapshotStep)[], confirmed: boolean): StepRuleIssue[] {
  return checkStepRules(steps.map((step) => {
    // Only a snapshot can hold a kind this build does not know, and it is held to the rules of the default one.
    const input = (stepKindRule(step.kind) ?? stepKindRule(undefined)!).ruleInput(step, 'snapshot');
    return input.runsThreads ? { ...input, childConfirms: confirmed } : input;
  }), 'snapshot');
}

/**
 * Whether the workflow each sub-thread is run with has a person confirm something before anything follows it: on every
 * route its answers can take, a step with `confirm = true` runs (before whatever it writes, as the rules have it). One
 * that cannot be run for a sub-thread has none.
 */
export function childConfirms(steps: readonly (WorkflowStep | SnapshotStep)[]): boolean {
  if (childStepsProblem(steps) !== null) return false;
  const routes = enumerateRoutes(steps.map((step) => ({
    id: step.id, after: step.after, when: step.when, choices: step.kind === 'evaluate' ? step.choices : undefined,
  })));
  return routes.every((route) => steps.some((step) => step.confirm && route.running.has(step.id)));
}

/** Why a workflow with a `threads` step cannot be used with the workflow it runs, as far as confirmation goes; or null. */
export function unconfirmedWritesProblem(parent: Workflow, child: Workflow): string | null {
  if (childConfirms(child.steps)) return null;
  const issues = stepRuleIssues(parent.steps, false);
  return issues.length === 0 ? null
    : `asks a person to confirm nothing on some route, so what follows it cannot write: ${describeIssues(issues)}`;
}

/** As `childStepsProblem`, for a definition, which also says what it takes: the request of one sub-thread. */
export function childWorkflowProblem({ input, steps }: Workflow): string | null {
  if (input.kind !== 'request') return `has input.kind = "${input.kind}": it must be "request"`;
  return childStepsProblem(steps);
}

export interface BatchItemOrder {
  threadId: number;
  request: string;
  /** The sub-threads that have to be done first. */
  after: readonly number[];
}

export interface BatchProblem {
  /** Null for what is not one item's. */
  threadId: number | null;
  code:
    | 'items_required' | 'items_too_many' | 'max_parallel_invalid' | 'item_duplicate' | 'item_request_empty'
    | 'item_after_self' | 'item_after_unknown' | 'item_after_duplicate' | 'item_after_cycle';
  message: string;
}

/** The items that wait for each other: what is left after those whose turn can come are taken away again and again. */
function inCycle(items: readonly BatchItemOrder[]): number[] {
  const waiting = new Map(items.map((item) => [item.threadId, item.after.filter((id) => id !== item.threadId)]));
  for (;;) {
    const free = [...waiting].filter(([, after]) => after.every((id) => !waiting.has(id))).map(([id]) => id);
    if (free.length === 0) break;
    for (const id of free) waiting.delete(id);
  }
  // Of what is left, only those that lead back to themselves are on a circle; the others just wait for one.
  return [...waiting.keys()].filter((start) => {
    const seen = new Set<number>();
    const next = [...waiting.get(start)!];
    while (next.length > 0) {
      const id = next.pop()!;
      if (id === start) return true;
      if (seen.has(id)) continue;
      seen.add(id);
      next.push(...(waiting.get(id) ?? []));
    }
    return false;
  });
}

/** Why the list of items and the number at once cannot be carried out, whatever the sub-threads are like. */
export function batchProblems(items: readonly BatchItemOrder[], maxParallel: number): BatchProblem[] {
  const problems: BatchProblem[] = [];
  const add = (threadId: number | null, code: BatchProblem['code'], message: string): void => {
    problems.push({ threadId, code, message });
  };
  if (items.length === 0) add(null, 'items_required', 'Choose the sub-threads to carry out');
  if (items.length > MAX_BATCH_ITEMS) add(null, 'items_too_many', `${MAX_BATCH_ITEMS} sub-threads at most`);
  if (!Number.isInteger(maxParallel) || maxParallel < 1 || maxParallel > MAX_BATCH_PARALLEL) {
    add(null, 'max_parallel_invalid', `1 to ${MAX_BATCH_PARALLEL} sub-threads at once`);
  }
  const listed = new Set(items.map((item) => item.threadId));
  const seen = new Set<number>();
  for (const { threadId, request, after } of items) {
    if (seen.has(threadId)) add(threadId, 'item_duplicate', `Thread ${threadId} is listed twice`);
    seen.add(threadId);
    if (request.trim() === '') add(threadId, 'item_request_empty', `Write what is to be done in thread ${threadId}`);
    if (after.includes(threadId)) add(threadId, 'item_after_self', `Thread ${threadId} cannot wait for itself`);
    if (new Set(after).size !== after.length) add(threadId, 'item_after_duplicate', `Thread ${threadId} names the same thread twice to wait for`);
    const unknown = after.filter((id) => !listed.has(id));
    if (unknown.length > 0) add(threadId, 'item_after_unknown', `Thread ${threadId} waits for threads that are not listed: ${unknown.join(', ')}`);
  }
  for (const threadId of inCycle(items)) add(threadId, 'item_after_cycle', `Thread ${threadId} is in a circle of threads waiting for each other`);
  return problems;
}
