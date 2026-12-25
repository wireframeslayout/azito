import type { DiffLine } from './lineDiff';
import type { OperationKind, ProposalStatus, Provenance, WikiPageKind, WikiScope } from './wikiTypes';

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
  snippet: string;
}

export interface PageView extends PageSummary {
  source: string;
  body: string;
  /** What the automatic updates nobody has looked at added. */
  unreviewedChanges: Array<{ operationId: number; addedLines: string[] }>;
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
  createdAt: string;
  decidedAt: string | null;
}

export type ProposalDetail = ProposalView & { diff: DiffLine[] };

export interface HistoryEntry {
  operationId: number;
  scope: WikiScope;
  pageId: string;
  kind: OperationKind;
  auto: boolean;
  reverted: boolean;
  reviewed: boolean;
  commit: string | null;
  createdAt: string;
  proposalId: number | null;
  provenance: Provenance | null;
}
