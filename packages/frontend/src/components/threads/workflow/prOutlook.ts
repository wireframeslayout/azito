import type { WorkflowRunPreview } from '@azito/contract';

/** What can be said, before the start, of the PR of a run. `maybe`: it is tried, and may not come of it. */
export type PrOutlook = 'made' | 'maybe' | 'no';

/**
 * `pushes`: the workflow has a step whose push the hub checks. The one place that says whether a PR is to be spoken of:
 * it is not where it is not asked for, no step pushes, or there is nothing to open one from.
 */
export function prOutlook(
  { target, notices }: Pick<WorkflowRunPreview, 'target' | 'notices'>, pushes: boolean,
): PrOutlook {
  if (target.skipPr || !pushes || notices.some(({ code }) => code === 'push_no_remote' || code === 'pr_not_possible')) return 'no';
  return notices.some(({ code }) => code === 'pr_uncertain') ? 'maybe' : 'made';
}
