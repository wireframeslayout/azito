import type { OperationKind, ProposalStatus, Provenance } from './wikiTypes';

export interface NewProposal {
  folder: string;
  pageId: string;
  baseContent: string | null;
  content: string;
  provenance: Provenance;
  manualReasons: string[];
}

export interface ProposalRecord extends NewProposal {
  id: number;
  status: ProposalStatus;
  createdAt: string;
  decidedAt: string | null;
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
}

export interface OperationRecord extends NewOperation {
  id: number;
  status: 'started' | 'done' | 'failed';
  commitSha: string | null;
  createdAt: string;
  reviewedAt: string | null;
  revertedAt: string | null;
}
