import type { OperationRecord, ProposalRecord } from './wikiRecords';
import type { Conflict, OperationKind, ProposalStatus, SecretFinding } from './wikiTypes';

export interface ProposalRow {
  id: number; folder: string; page_id: string; base_content: string | null; content: string;
  provenance_by: string; provenance_source: string; provenance_source_version: string | null; session_id: string | null; external: number;
  manual_reasons: string; conflict: Conflict; secret_findings: string; revision: number;
  status: ProposalStatus; created_at: string; decided_at: string | null; answer_id: string | null;
}

export interface OperationRow {
  id: number; op_key: string; folder: string; page_id: string; kind: OperationKind; proposal_id: number | null;
  target_operation_id: number | null; auto: number; before_content: string | null; after_content: string | null; committed_before: string | null;
  seen_after: string | null; auto_apply: OperationRecord['autoApply'];
  status: OperationRecord['status']; commit_sha: string | null; created_at: string; reviewed_at: string | null; reverted_at: string | null;
}

export function toProposal(row: ProposalRow): ProposalRecord {
  return {
    id: row.id, folder: row.folder, pageId: row.page_id, baseContent: row.base_content, content: row.content,
    provenance: {
      by: row.provenance_by, source: row.provenance_source, external: row.external === 1,
      ...(row.provenance_source_version !== null ? { sourceVersion: row.provenance_source_version } : {}),
      ...(row.session_id !== null ? { sessionId: row.session_id } : {}),
    },
    manualReasons: JSON.parse(row.manual_reasons) as string[],
    conflict: row.conflict,
    secretFindings: JSON.parse(row.secret_findings) as SecretFinding[],
    revision: row.revision, status: row.status, createdAt: row.created_at, decidedAt: row.decided_at, answerId: row.answer_id,
  };
}

export function toOperation(row: OperationRow): OperationRecord {
  return {
    id: row.id, key: row.op_key, folder: row.folder, pageId: row.page_id, kind: row.kind, proposalId: row.proposal_id,
    targetOperationId: row.target_operation_id, auto: row.auto === 1, beforeContent: row.before_content,
    afterContent: row.after_content, committedBefore: row.committed_before, seenAfter: row.seen_after, autoApply: row.auto_apply,
    status: row.status, commitSha: row.commit_sha, createdAt: row.created_at, reviewedAt: row.reviewed_at, revertedAt: row.reverted_at,
  };
}
