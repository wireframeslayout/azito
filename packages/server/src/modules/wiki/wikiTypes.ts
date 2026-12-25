import { WIKI_CONFLICTS, WIKI_PAGE_KINDS, WIKI_PROPOSAL_STATUSES } from '@azito/contract';

export { WIKI_CONFLICTS, WIKI_PAGE_KINDS, WIKI_PROPOSAL_STATUSES };
export type WikiPageKind = (typeof WIKI_PAGE_KINDS)[number];

export type WikiScope = { type: 'global' } | { type: 'project'; projectId: number };

/**
 * Who is asking. An operator sees every scope and decides; a session (an agent's conversation, via MCP) reads and proposes
 * within its own project and the global wiki, nothing else.
 */
export type WikiAccess =
  | { role: 'operator' }
  /** `isCurrent`: whether the conversation may still act; asked again where a write has waited for its turn. */
  | { role: 'session'; projectId: number; sessionId: number; isCurrent(): boolean };

/** What the wiki needs to know of a project. `createdAt` keeps the folder of a project apart from one that later reuses its id. */
export interface WikiProjectRef {
  id: number;
  createdAt: string;
}

export interface WikiProjectDirectory {
  findAll(): WikiProjectRef[];
  findById(id: number): WikiProjectRef | null;
}

export interface PageContent {
  title: string;
  kind: WikiPageKind;
  /** Where the content comes from. */
  source: string;
  /** `YYYY-MM-DD` a person last looked the page over. */
  reviewedOn: string | null;
  /** "Cannot be overridden"; global rules only. */
  locked: boolean;
  /** An automatic update is waiting for a person to look at it. */
  autoUpdated: boolean;
  body: string;
}

export interface Provenance {
  /** Who proposes. */
  by: string;
  /** What the change is based on. */
  source: string;
  sourceVersion?: string | undefined;
  /** The conversation it comes from. */
  sessionId?: string | undefined;
  /** The conversation read outside material. Unknown counts as yes. */
  external?: boolean | undefined;
}

export interface ProposalInput {
  scope: WikiScope;
  /** Omitted for a new page: one is made. */
  pageId?: string | undefined;
  /** The `version` of the page the change was written against; required for an existing page. */
  baseVersion?: string | undefined;
  title?: string | undefined;
  kind?: WikiPageKind | undefined;
  source?: string | undefined;
  locked?: boolean | undefined;
  body: string;
  /** Whether the change disagrees with other pages or rules, as far as the proposer knows. */
  conflict: Conflict;
  provenance: Provenance;
  /** `false`: never applied by itself (a person's own edit, which they apply themselves). */
  autoApply?: boolean | undefined;
}

export interface ProposalResult {
  proposalId: number;
  pageId: string;
  autoApplied: boolean;
  operationId: number | null;
  /** Why a person has to apply it (empty when it was applied). */
  manualReasons: string[];
}

export interface WikiSettings {
  autoApplyEnabled: boolean;
  autoApplyMaxLines: number;
}

export type ProposalStatus = (typeof WIKI_PROPOSAL_STATUSES)[number];
export type Conflict = (typeof WIKI_CONFLICTS)[number];

/** Where something that looks like a secret is; never the value itself. */
export interface SecretFinding {
  field: string;
  /** 1-based, within the field. */
  line: number;
  type: string;
  /** `certain` (a known key format) is refused; `possible` is for a person to judge. */
  certainty: 'certain' | 'possible';
}

export type OperationKind = 'apply' | 'revert' | 'review';

export interface WikiStatus {
  available: boolean;
  reason?: string;
}

export class WikiError extends Error {
  constructor(readonly status: 400 | 403 | 404 | 409 | 501, readonly code: string, message: string) {
    super(message);
    this.name = 'WikiError';
  }
}
