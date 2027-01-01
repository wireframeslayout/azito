import { automationRuleProblems, type AutomationRuleCode } from '@azito/shared';
import type { GitProviderService } from '../git/providers/GitProviderService';
import { GitProviderHttpError } from '../git/providers/types';
import type { IProjectRepository } from '../projects/Project';
import { branchProblems } from '../workflows/start/resolveRunTarget';
import type { Workflow } from '../workflows/Workflow';
import type { WorkflowLoader } from '../workflows/WorkflowLoader';
import type { AutomationSettings, FieldProblem } from './Automation';
import { READ_REQUEST_MS, readFailure } from './issues/readOpenIssues';
import { isTimeZone } from './nextRunAt';

export interface SettingsCheckDeps {
  workflowLoader: Pick<WorkflowLoader, 'get'>;
  projectRepo: Pick<IProjectRepository, 'findById' | 'findRepositoryById'>;
  gitProvider: Pick<GitProviderService, 'isPublicRepository'>;
}

export type CheckedSettings = Pick<AutomationSettings, 'workflow' | 'baseBranch' | 'trigger'> & {
  /** Who is allowed has no part in whether the rest can be. */
  target: { kind: 'fixed' } | { kind: 'issues'; repositoryId: number; labels: string[] };
};

export interface CheckedProblems {
  problems: FieldProblem[];
  /** How long the provider asked to be left alone, where it did while asked about the repository. */
  retryAfterMs: number | null;
}

const field = (name: string, code: string, message: string): FieldProblem => ({ field: name, code, message });

/** GitLab's list reads these as "no label" and "any label", whatever their case: issues anyone may write would be taken. */
const GITLAB_RESERVED_LABELS: readonly string[] = ['none', 'any'];
/** Spaces, format and control characters, and what else is drawn as nothing (U+200B, U+3164, U+2800, …). */
const INVISIBLE = /[\s\p{Cc}\p{Cf}\p{Default_Ignorable_Code_Point}\u2800]/gu;

function labelProblems(provider: string, labels: string[]): FieldProblem[] {
  if (labels.some((label) => label.replace(INVISIBLE, '') === '')) {
    return [field('target.labels', 'invisible_label', 'A label cannot be of characters that are not seen only')];
  }
  const reserved = provider === 'gitlab' ? labels.find((label) => GITLAB_RESERVED_LABELS.includes(label.toLowerCase())) : undefined;
  return reserved === undefined ? []
    : [field('target.labels', 'reserved_label', `GitLab does not take "${reserved}" as the name of a label`)];
}

/** What each refusal of the rule shared with the form is said as. */
function ruleMessage(code: AutomationRuleCode, workflow: Workflow, { trigger }: CheckedSettings): string {
  switch (code) {
    case 'workflow_not_standalone': return 'The workflow is run by other workflows only';
    case 'workflow_many_targets': return 'A workflow that works on many at once cannot be automated';
    case 'trigger_not_allowed':
      return trigger.kind === 'schedule' ? 'The workflow cannot be started by time' : 'The workflow cannot be started by an issue';
    case 'target_needs_issues': return 'Watching issues needs the issues as the target';
    case 'input_not_accepted': return `The workflow takes "${workflow.input.kind}" as input, not this target`;
  }
}

/** Whether the workflow takes what starts it and what it is given. */
function workflowProblems(workflow: Workflow, settings: CheckedSettings): FieldProblem[] {
  return automationRuleProblems(workflow, { trigger: settings.trigger.kind, target: settings.target.kind })
    .map(({ field: name, code }) => field(name, code, ruleMessage(code, workflow, settings)));
}

async function issueTargetProblems(projectId: number, { target }: CheckedSettings, deps: SettingsCheckDeps): Promise<CheckedProblems> {
  const said = (problems: FieldProblem[], retryAfterMs: number | null = null): CheckedProblems => ({ problems, retryAfterMs });
  if (target.kind !== 'issues') return said([]);
  const registered = deps.projectRepo.findById(projectId)?.repositories.some((repo) => repo.id === target.repositoryId);
  const repository = registered ? deps.projectRepo.findRepositoryById(target.repositoryId) : null;
  if (!repository) return said([field('target.repositoryId', 'repository_not_found', 'The repository is not one of the project')]);
  if (target.labels.length > 0) return said(labelProblems(repository.provider, target.labels));
  let isPublic: boolean;
  try {
    // Also asked in the automation's lock: an answer that never comes must not hold it.
    isPublic = await deps.gitProvider.isPublicRepository(repository, { signal: AbortSignal.timeout(READ_REQUEST_MS) });
  } catch (err) {
    console.warn(`[automations] whether repository ${repository.id} is public cannot be read (${readFailure(err)})`);
    return said(
      [field('target.labels', 'repository_unreadable', 'Whether the repository is public cannot be read: name a label, or try again')],
      err instanceof GitProviderHttpError ? err.retryAfterMs : null,
    );
  }
  return said(isPublic ? [field('target.labels', 'public_repository_needs_label', 'Name a label: the repository is public')] : []);
}

/**
 * Why these settings cannot be an automation of the project, field by field. Whether a repository is public is as of now:
 * one made public later has to be looked at again just before a run (C5-4). C5-4 also matches the labels of each issue it
 * reads against these on the hub, and does not leave it to the provider's filter.
 */
export async function checkSettings(projectId: number, settings: CheckedSettings, deps: SettingsCheckDeps): Promise<CheckedProblems> {
  const problems: FieldProblem[] = [];
  if (settings.trigger.kind === 'schedule' && !isTimeZone(settings.trigger.timeZone)) {
    problems.push(field('trigger.timeZone', 'unknown_time_zone', `Unknown time zone: ${settings.trigger.timeZone}`));
  }
  problems.push(...branchProblems({ baseBranch: settings.baseBranch ?? undefined })
    .map(({ code, message }) => field('baseBranch', code, message)));
  const lookup = deps.workflowLoader.get(settings.workflow, projectId);
  if (lookup.kind === 'found') problems.push(...workflowProblems(lookup.loaded.workflow, settings));
  else if (lookup.kind === 'broken') problems.push(field('workflow', 'workflow_broken', `Workflow "${settings.workflow}" is broken: ${lookup.problem.reason}`));
  else problems.push(field('workflow', 'workflow_not_found', `Workflow "${settings.workflow}" was not found`));
  const ofIssues = await issueTargetProblems(projectId, settings, deps);
  return { problems: [...problems, ...ofIssues.problems], retryAfterMs: ofIssues.retryAfterMs };
}
