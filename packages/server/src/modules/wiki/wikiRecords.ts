import type { Conflict, OperationKind, ProposalStatus, Provenance, SecretFinding } from './wikiTypes';

export interface PageState {
  /** The page as a person last saw it; null when nobody has. */
  seenContent: string | null;
  autoBlocked: boolean;
}

export interface NewProposal {
  folder: string;
  pageId: string;
  baseContent: string | null;
  content: string;
  provenance: Provenance;
  manualReasons: string[];
  conflict: Conflict;
  secretFindings: SecretFinding[];
}

export interface ProposalRecord extends NewProposal {
  id: number;
  revision: number;
  status: ProposalStatus;
  createdAt: string;
  decidedAt: string | null;
  /** The held answer that decided it, or was applying it; null when a person decided directly. */
  answerId: string | null;
}

export interface NewOperation {
  key: string;
  folder: string;
  pageId: string;
  kind: OperationKind;
  proposalId: number | null;
  targetOperationId: number | null;
  auto: boolean;
  /** The file as it was (working copy) and as it becomes; null = no file. */
  beforeContent: string | null;
  afterContent: string | null;
  /** The file in the last commit when the change was written down. */
  committedBefore: string | null;
  seenAfter: string | null;
  autoApply: 'block' | 'allow' | null;
}

export interface OperationRecord extends NewOperation {
  id: number;
  status: 'started' | 'cancelling' | 'done' | 'failed' | 'conflict';
  commitSha: string | null;
  createdAt: string;
  reviewedAt: string | null;
  revertedAt: string | null;
}
