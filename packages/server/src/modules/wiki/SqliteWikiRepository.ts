// What the page files do not hold: proposals, the journal of changes, settings.
import type { Database } from 'better-sqlite3';
import { toOperation, toProposal, type OperationRow, type ProposalRow } from './wikiRows';
import type { NewOperation, NewProposal, OperationRecord, ProposalRecord } from './wikiRecords';
import type { ProposalStatus, WikiSettings } from './wikiTypes';

export class SqliteWikiRepository {
  constructor(private readonly db: Database) {}

  transaction(work: () => void): void {
    this.db.transaction(work)();
  }

  getSettings(): WikiSettings {
    const row = this.db.prepare('SELECT * FROM wiki_settings WHERE id = 1').get() as { auto_apply_enabled: number; auto_apply_max_lines: number };
    return { autoApplyEnabled: row.auto_apply_enabled === 1, autoApplyMaxLines: row.auto_apply_max_lines };
  }

  updateSettings(settings: WikiSettings): void {
    this.db.prepare('UPDATE wiki_settings SET auto_apply_enabled = ?, auto_apply_max_lines = ? WHERE id = 1')
      .run(Number(settings.autoApplyEnabled), settings.autoApplyMaxLines);
  }

  insertProposal(p: NewProposal): number {
    const { lastInsertRowid } = this.db.prepare(
      `INSERT INTO wiki_proposals (folder, page_id, base_content, content, provenance_by, provenance_source,
         provenance_source_version, session_id, external, manual_reasons, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
    ).run(p.folder, p.pageId, p.baseContent, p.content, p.provenance.by, p.provenance.source,
      p.provenance.sourceVersion ?? null, p.provenance.sessionId ?? null, Number(p.provenance.external), JSON.stringify(p.manualReasons));
    return Number(lastInsertRowid);
  }

  findProposal(id: number): ProposalRecord | null {
    const row = this.db.prepare('SELECT * FROM wiki_proposals WHERE id = ?').get(id) as ProposalRow | undefined;
    return row ? toProposal(row) : null;
  }

  listProposals(folders: string[], status?: ProposalStatus): ProposalRecord[] {
    const rows = this.db.prepare(
      `SELECT * FROM wiki_proposals WHERE folder IN (${folders.map(() => '?').join(', ')}) ${status ? 'AND status = ?' : ''} ORDER BY id DESC`,
    ).all(...folders, ...(status ? [status] : [])) as ProposalRow[];
    return rows.map(toProposal);
  }

  proposalsOfPage(folder: string, pageId: string, status: ProposalStatus): ProposalRecord[] {
    const rows = this.db.prepare('SELECT * FROM wiki_proposals WHERE folder = ? AND page_id = ? AND status = ?')
      .all(folder, pageId, status) as ProposalRow[];
    return rows.map(toProposal);
  }

  setProposalStatus(id: number, status: ProposalStatus): void {
    this.db.prepare("UPDATE wiki_proposals SET status = ?, decided_at = datetime('now') WHERE id = ?").run(status, id);
  }

  insertOperation(op: NewOperation): number {
    const { lastInsertRowid } = this.db.prepare(
      `INSERT INTO wiki_operations (op_key, folder, page_id, kind, proposal_id, target_operation_id, auto,
         before_content, after_content, committed_before, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'started')`,
    ).run(op.key, op.folder, op.pageId, op.kind, op.proposalId, op.targetOperationId, Number(op.auto),
      op.beforeContent, op.afterContent, op.committedBefore);
    return Number(lastInsertRowid);
  }

  findOperation(id: number): OperationRecord | null {
    const row = this.db.prepare('SELECT * FROM wiki_operations WHERE id = ?').get(id) as OperationRow | undefined;
    return row ? toOperation(row) : null;
  }

  unfinishedOperations(): OperationRecord[] {
    return this.operations("status = 'started' ORDER BY id", []);
  }

  history(folders: string[], pageId?: string): OperationRecord[] {
    const condition = `status = 'done' AND folder IN (${folders.map(() => '?').join(', ')}) ${pageId ? 'AND page_id = ?' : ''}`;
    return this.operations(`${condition} ORDER BY id DESC LIMIT 200`, [...folders, ...(pageId ? [pageId] : [])]);
  }

  revertedOperations(folder: string, pageId: string): OperationRecord[] {
    return this.operations('folder = ? AND page_id = ? AND reverted_at IS NOT NULL', [folder, pageId]);
  }

  /** Automatic updates of the page that no person has looked at or reverted. */
  unreviewedAuto(folder: string, pageId: string): OperationRecord[] {
    return this.operations(
      "folder = ? AND page_id = ? AND status = 'done' AND auto = 1 AND reviewed_at IS NULL AND reverted_at IS NULL ORDER BY id",
      [folder, pageId],
    );
  }

  finishOperation(id: number, commitSha: string): void {
    this.db.prepare("UPDATE wiki_operations SET status = 'done', commit_sha = ? WHERE id = ?").run(commitSha, id);
  }

  failOperation(id: number): void {
    this.db.prepare("UPDATE wiki_operations SET status = 'failed' WHERE id = ?").run(id);
  }

  markReverted(id: number): void {
    this.db.prepare("UPDATE wiki_operations SET reverted_at = datetime('now') WHERE id = ?").run(id);
  }

  markReviewed(folder: string, pageId: string): void {
    this.db.prepare("UPDATE wiki_operations SET reviewed_at = datetime('now') WHERE folder = ? AND page_id = ? AND auto = 1 AND reviewed_at IS NULL")
      .run(folder, pageId);
  }

  private operations(where: string, params: string[]): OperationRecord[] {
    const rows = this.db.prepare(`SELECT * FROM wiki_operations WHERE ${where}`).all(...params) as OperationRow[];
    return rows.map(toOperation);
  }
}
