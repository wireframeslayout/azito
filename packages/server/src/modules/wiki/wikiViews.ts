import type { AnnotatedDiffLine } from './lineDiff';
import type { Conflict, OperationKind, ProposalStatus, Provenance, SecretFinding, WikiPageKind, WikiScope } from './wikiTypes';

export interface PageSummary {
  scope: WikiScope;
  pageId: string;
  title: string;
  kind: WikiPageKind;
  reviewedOn: string | null;
  locked: boolean;
  unreviewedAutoUpdate: boolean;
  version: string;
}

export interface SearchHit extends PageSummary {
  /** `all`: every word of the query is in the page. `partial`: the query is a sentence and the page shares the most with it. */
  match: 'all' | 'partial';
  snippet: string;
}

export interface PageView extends PageSummary {
  source: string;
  body: string;
  /** What the automatic updates nobody has looked at did. */
  unreviewedChanges: Array<{ operationId: number; addedLines: string[]; removedLines: string[] }>;
  /** Their sum: the body as last seen against the body now. */
  changesSinceSeen: AnnotatedDiffLine[];
  /** A refusal stopped automatic updates of this page. */
  autoApplyBlocked: boolean;
}

export interface ProposalView {
  id: number;
  scope: WikiScope;
  pageId: string;
  title: string;
  status: ProposalStatus;
  isNewPage: boolean;
  provenance: Provenance;
  external: boolean;
  manualReasons: string[];
  conflict: Conflict;
  secretFindings: SecretFinding[];
  /** Goes back with `apply`: the proposal as it was looked at. */
  revision: number;
  createdAt: string;
  decidedAt: string | null;
}

export type ProposalDetail = ProposalView & {
  diff: AnnotatedDiffLine[];
  /** `diff` starts from what was last seen, and `apply` needs `confirmUnseen`. */
  requiresUnseenConfirmation: boolean;
  /** The part of `diff` nobody has looked at yet (last seen against the page now); empty without the flag above. */
  unseenChanges: AnnotatedDiffLine[];
};

export interface HistoryEntry {
  operationId: number;
  scope: WikiScope;
  pageId: string;
  /** The page's title as this change left it (or found it, for a removal). */
  title: string;
  kind: OperationKind;
  /** `conflict`: the change was cut short and the page was changed by something else, so it was left out. */
  status: 'done' | 'conflict';
  auto: boolean;
  reverted: boolean;
  reviewed: boolean;
  commit: string | null;
  createdAt: string;
  proposalId: number | null;
  provenance: Provenance | null;
}

export interface RevertPreview {
  /** False when the change was already reverted or the page changed since. */
  revertible: boolean;
  /** The page file now against what taking the change back makes it. */
  diff: AnnotatedDiffLine[];
}

/** A proposal of a conversation that waits or was applied. */
export interface SessionProposal {
  id: number;
  sessionId: number;
  scope: WikiScope;
  pageId: string;
  title: string;
  status: 'pending' | 'applied';
  createdAt: string;
  decidedAt: string | null;
}

export interface RejectedSessionProposal extends Omit<SessionProposal, 'status'> {
  status: 'rejected';
}
