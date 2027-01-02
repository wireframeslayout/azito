import { createHash } from 'crypto';
import type { AutomationFireView, KeptWorktreeCode } from '@azito/contract';
import { canonicalJson } from '../workflows/snapshot/fingerprint';

/** The service and host an issue was read from. */
export interface IssueSource {
  provider: 'github' | 'gitlab';
  host: string;
}

/**
 * The issue a fire is of, as it was copied: these strings are what a person is shown, what the answer is bound to and what
 * `request` is made of.
 */
export interface FireIssue {
  repositoryId: number;
  /** Absent in a fire recorded before it was kept. */
  source?: IssueSource;
  /** `owner/name` as registered when it was read. */
  repository: string;
  number: number;
  title: string;
  body: string;
  url: string;
}

/** What a fire is given to work on, as it was when the fire was made. */
export interface FireInput {
  title: string;
  request: string;
  /** Who wrote an issue's text; null for what an operator wrote. */
  author: string | null;
  fetchedAt: string;
  /** Of a fire of an issue. */
  issue?: FireIssue;
}

/** Where the clearing of a finished fire's worktree stands. */
export interface FireCleanup {
  state: 'pending' | 'removing' | 'removed' | 'kept';
  /** Why it was kept, and what that is about. */
  code: KeptWorktreeCode | null;
  detail: string | null;
  /** The folder and the branch to be dropped with it, written before the removal begins. */
  path: string | null;
  branch: string | null;
  /** When it became due. */
  since: string;
}

/**
 * One time an automation runs. The state of its run is not copied here: a fire holds the way to the start, and what the
 * run came to once it has ended.
 */
export interface AutomationFire extends Omit<AutomationFireView, 'issue' | 'unattendedAuthor' | 'trigger' | 'worktree'> {
  /** The clearing of its run's worktree; null for a fire whose worktree is not to be cleared by itself. */
  cleanup: FireCleanup | null;
  automationId: number;
  /** Counts what a person has been asked to approve: the same fire asked again has a higher one. */
  rev: number;
  /** The ID of the answer that decided it. */
  answerId: string | null;
  /** The settings it was made under. */
  automationRev: number;
  /** The approval a `due` fire was made under; null for one that was tried. */
  approvalNo: number | null;
  /** The scheduled time of a `due` fire. */
  dueAt: string | null;
  input: FireInput;
  /** The service's number of the author it starts without approval for; null where a person approves. */
  unattendedAuthorId: number | null;
  /** The ID the run is started with: a run that holds it is this fire's run. */
  startRequestId: string;
  /** Since when there has been no room on the server; null when it has not been short of it. */
  waitingSince: string | null;
}

export const hashFireInput = ({ title, request, author }: FireInput): string => (
  createHash('sha256').update(canonicalJson({ title, request, author })).digest('hex')
);

/** A fire of a time holds the time it was of; one the watch made of an issue holds none. */
function triggerOf({ kind, rerunOf, dueAt }: AutomationFire): AutomationFireView['trigger'] {
  if (kind === 'trial') return rerunOf === null ? 'trial' : 'rerun';
  return dueAt === null ? 'issue' : 'schedule';
}

function worktreeView(cleanup: FireCleanup | null): AutomationFireView['worktree'] {
  if (cleanup?.state === 'removed') return { state: 'removed' };
  return cleanup?.state === 'kept' ? { state: 'kept', code: cleanup.code!, detail: cleanup.detail } : null;
}

export function fireView(fire: AutomationFire): AutomationFireView {
  const { id, number, kind, state, outcome, reason, reasonDetail, childThreadId, childThread, runId, cancelRequested, createdAt, endedAt, rerunOf, input } = fire;
  const issue = input.issue ? { number: input.issue.number, title: input.issue.title, author: input.author } : null;
  const unattendedAuthor = fire.unattendedAuthorId === null ? null : input.author;
  return { id, number, kind, trigger: triggerOf(fire), state, outcome, reason, reasonDetail, childThreadId, childThread, runId, cancelRequested, createdAt, endedAt, issue, unattendedAuthor, rerunOf, worktree: worktreeView(fire.cleanup) };
}
