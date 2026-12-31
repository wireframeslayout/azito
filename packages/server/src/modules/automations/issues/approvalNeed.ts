// The one place that says whether an issue may start without a person. Whatever cannot be told asks for one.
import type { GitProviderService } from '../../git/providers/GitProviderService';
import { GitProviderHttpError, type IssueProvenance, type RemoteIssue } from '../../git/providers/types';
import type { ProjectRepositoryWithToken } from '../../projects/Project';
import { selectedAuthor, type AllowedAuthor } from './allowedAuthors';
import { issueWords } from './issueInput';
import { READ_REQUEST_MS, readFailure } from './readOpenIssues';

/** Why the issue of an allowed author is asked about all the same. */
export type ApprovalWhy =
  | 'written_by_app' | 'imported' | 'history_unreadable' | 'history_unknown' | 'edited_by_other' | 'moved' | 'text_differs';

export type ApprovalNeed =
  | { required: false; authorId: number }
  /** `why` is null for an author who is not allowed, which needs no telling. */
  | { required: true; why: ApprovalWhy | null; retryAfterMs: number | null };

export interface ApprovalNeedDeps {
  reader: Pick<GitProviderService, 'getIssueProvenance'>;
  warn(message: string): void;
}

const ask = (why: ApprovalWhy | null, retryAfterMs: number | null = null): ApprovalNeed => ({ required: true, why, retryAfterMs });

/**
 * `issue` is what the copy that would be run was made of. The service's record is read only for an allowed author, and has
 * to answer with the same words: what was rewritten between the two reads is not taken.
 */
export async function approvalNeed(
  issue: RemoteIssue, repository: ProjectRepositoryWithToken, allowed: AllowedAuthor[], deps: ApprovalNeedDeps,
): Promise<ApprovalNeed> {
  const author = selectedAuthor(repository, allowed, issue.user.id);
  if (!author) return ask(null);
  // A bot that is allowed writes through its app.
  if (issue.viaApp && author.kind !== 'bot') return ask('written_by_app');
  if (issue.fromElsewhere) return ask('imported');
  let provenance: IssueProvenance;
  try {
    provenance = await deps.reader.getIssueProvenance(repository, issue.number, { signal: AbortSignal.timeout(READ_REQUEST_MS), noRedirect: true });
  } catch (err) {
    deps.warn(`[automations] the record of edits of an issue could not be read (${readFailure(err)})`);
    return ask('history_unreadable', err instanceof GitProviderHttpError ? err.retryAfterMs : null);
  }
  if (provenance.verdict === 'edited_by_other' || provenance.verdict === 'moved') return ask(provenance.verdict);
  if (provenance.verdict !== 'clean' || provenance.authorId !== author.userId || provenance.authorKind !== author.kind) {
    return ask('history_unknown');
  }
  const read = issueWords(issue);
  const recorded = issueWords(provenance);
  if (recorded.title !== read.title || recorded.body !== read.body) return ask('text_differs');
  return { required: false, authorId: author.userId };
}
