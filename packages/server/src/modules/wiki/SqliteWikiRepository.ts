// What the page files do not hold: proposals, the journal of changes, what a person has seen, settings.
import type { Database } from 'better-sqlite3';
import { toOperation, toProposal, type OperationRow, type ProposalRow } from './wikiRows';
import type { NewOperation, NewProposal, OperationRecord, PageState, ProposalRecord } from './wikiRecords';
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

  pageState(folder: string, pageId: string): PageState {
    const row = this.db.prepare('SELECT seen_content, auto_blocked FROM wiki_page_state WHERE folder = ? AND page_id = ?')
      .get(folder, pageId) as { seen_content: string | null; auto_blocked: number } | undefined;
    return { seenContent: row?.seen_content ?? null, autoBlocked: row?.auto_blocked === 1 };
  }

  setSeen(folder: string, pageId: string, content: string | null, commit: string): void {
    this.db.prepare(
      `INSERT INTO wiki_page_state (folder, page_id, seen_content, seen_commit) VALUES (?, ?, ?, ?)
       ON CONFLICT (folder, page_id) DO UPDATE SET seen_content = excluded.seen_content, seen_commit = excluded.seen_commit`,
    ).run(folder, pageId, content, commit);
  }

  setAutoBlocked(folder: string, pageId: string, blocked: boolean): void {
    this.db.prepare(
      `INSERT INTO wiki_page_state (folder, page_id, auto_blocked) VALUES (?, ?, ?)
       ON CONFLICT (folder, page_id) DO UPDATE SET auto_blocked = excluded.auto_blocked`,
    ).run(folder, pageId, Number(blocked));
  }

  insertProposal(p: NewProposal): number {
    const { lastInsertRowid } = this.db.prepare(
      `INSERT INTO wiki_proposals (folder, page_id, base_content, content, provenance_by, provenance_source,
         provenance_source_version, session_id, external, manual_reasons, conflict, secret_findings, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'pending')`,
    ).run(p.folder, p.pageId, p.baseContent, p.content, p.provenance.by, p.provenance.source,
      p.provenance.sourceVersion ?? null, p.provenance.sessionId ?? null, Number(p.provenance.external), JSON.stringify(p.manualReasons),
      p.conflict, JSON.stringify(p.secretFindings));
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

  /** The waiting proposals of these folders, oldest first. Raw rows: the reader decides what one broken row costs. */
  pendingRowsIn(folders: string[]): ProposalRow[] {
    return this.db.prepare(
      `SELECT * FROM wiki_proposals WHERE status = 'pending' AND folder IN (${folders.map(() => '?').join(', ')}) ORDER BY id`,
    ).all(...folders) as ProposalRow[];
  }

  /** What a person last saw of each page that has automatic updates nobody has looked at (`unreviewedAuto`), in one query. */
  seenOfUnreviewedPages(): Array<{ folder: string; pageId: string; seenContent: string | null }> {
    return this.db.prepare(
      `SELECT folder, page_id AS pageId, seen_content AS seenContent FROM wiki_page_state AS state WHERE EXISTS (
         SELECT 1 FROM wiki_operations AS op WHERE op.folder = state.folder AND op.page_id = state.page_id
           AND op.status = 'done' AND op.auto = 1 AND op.reviewed_at IS NULL AND op.reverted_at IS NULL)`,
    ).all() as Array<{ folder: string; pageId: string; seenContent: string | null }>;
  }

  setAnswerId(id: number, answerId: string | null): void {
    this.db.prepare('UPDATE wiki_proposals SET answer_id = ? WHERE id = ?').run(answerId, id);
  }

  /** The change that put this proposal into its page. */
  appliedOperationOf(proposalId: number): number {
    return this.db.prepare("SELECT id FROM wiki_operations WHERE proposal_id = ? AND status = 'done' ORDER BY id DESC")
      .pluck().get(proposalId) as number;
  }

  pendingOfPage(folder: string, pageId: string): ProposalRecord[] {
    const rows = this.db.prepare("SELECT * FROM wiki_proposals WHERE folder = ? AND page_id = ? AND status = 'pending'")
      .all(folder, pageId) as ProposalRow[];
    return rows.map(toProposal);
  }

  /** What these conversations proposed that still stands. Raw rows: the reader decides what one broken row costs. */
  standingRowsOfSessions(sessionIds: string[]): ProposalRow[] {
    return this.db.prepare(
      `SELECT * FROM wiki_proposals WHERE external = 1 AND status IN ('pending', 'applied')
       AND session_id IN (SELECT value FROM json_each(?))`,
    ).all(JSON.stringify(sessionIds)) as ProposalRow[];
  }

  activityRowsOfSessions(sessionIds: string[], before: { at: string; kind: string; sourceId: number } | null, limit: number): Array<Pick<ProposalRow, 'id' | 'session_id' | 'folder' | 'page_id' | 'content' | 'status' | 'created_at' | 'decided_at'> & { activity_kind: string; activity_at: string | null; at: string | null }> {
    const cursor = before ? 'WHERE (at, activity_kind, id) < (?, ?, ?)' : '';
    const params: unknown[] = [JSON.stringify(sessionIds)];
    if (before) params.push(before.at, before.kind, before.sourceId);
    params.push(limit + 1);
    return this.db.prepare(`
      WITH activity AS (
        SELECT id, session_id, folder, page_id, content, status, created_at, decided_at, 'wiki_proposed' AS activity_kind,
          strftime('%Y-%m-%dT%H:%M:%fZ', julianday(created_at)) AS at, created_at AS activity_at
        FROM wiki_proposals WHERE external = 1 AND session_id IN (SELECT value FROM json_each(?))
        UNION ALL
        SELECT id, session_id, folder, page_id, content, status, created_at, decided_at, 'wiki_applied' AS activity_kind,
          strftime('%Y-%m-%dT%H:%M:%fZ', julianday(decided_at)) AS at, decided_at AS activity_at
        FROM wiki_proposals WHERE external = 1 AND status = 'applied' AND decided_at IS NOT NULL AND session_id IN (SELECT value FROM json_each(?))
      )
      SELECT * FROM activity ${cursor} ORDER BY at DESC, activity_kind COLLATE BINARY DESC, id DESC LIMIT ?
    `).all(...[params[0], params[0], ...params.slice(1)]) as Array<Pick<ProposalRow, 'id' | 'session_id' | 'folder' | 'page_id' | 'content' | 'status' | 'created_at' | 'decided_at'> & { activity_kind: string; activity_at: string | null; at: string | null }>;
  }

  countPendingOfSession(sessionId: string): number {
    return this.db.prepare("SELECT COUNT(*) FROM wiki_proposals WHERE session_id = ? AND status = 'pending'")
      .pluck().get(sessionId) as number;
  }

  setProposalStatus(id: number, status: ProposalStatus): void {
    this.db.prepare("UPDATE wiki_proposals SET status = ?, decided_at = datetime('now') WHERE id = ?").run(status, id);
  }

  /** Moves a waiting proposal onto a newer page: what a person saw before no longer counts (`revision`). */
  rebaseProposal(id: number, baseContent: string, content: string): void {
    this.db.prepare('UPDATE wiki_proposals SET base_content = ?, content = ?, revision = revision + 1 WHERE id = ?').run(baseContent, content, id);
  }

  insertOperation(op: NewOperation): number {
    const { lastInsertRowid } = this.db.prepare(
      `INSERT INTO wiki_operations (op_key, folder, page_id, kind, proposal_id, target_operation_id, auto,
         before_content, after_content, committed_before, seen_after, auto_apply, status)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, ?, 'started')`,
    ).run(op.key, op.folder, op.pageId, op.kind, op.proposalId, op.targetOperationId, Number(op.auto),
      op.beforeContent, op.afterContent, op.committedBefore, op.seenAfter, op.autoApply);
    return Number(lastInsertRowid);
  }

  findOperation(id: number): OperationRecord | null {
    const row = this.db.prepare('SELECT * FROM wiki_operations WHERE id = ?').get(id) as OperationRow | undefined;
    return row ? toOperation(row) : null;
  }

  unfinishedOperations(): OperationRecord[] {
    return this.operations("status IN ('started', 'cancelling') ORDER BY id", []);
  }

  /** A change answered as failed whose file may still have to be put back. */
  cancellingOperation(folder: string, pageId: string): OperationRecord | null {
    return this.operations("folder = ? AND page_id = ? AND status = 'cancelling'", [folder, pageId])[0] ?? null;
  }

  hasFinishedOperations(): boolean {
    return this.operations("status = 'done' LIMIT 1", []).length > 0;
  }

  history(folders: string[], pageId?: string): OperationRecord[] {
    const condition = `status IN ('done', 'conflict') AND folder IN (${folders.map(() => '?').join(', ')}) ${pageId ? 'AND page_id = ?' : ''}`;
    return this.operations(`${condition} ORDER BY id DESC LIMIT 200`, [...folders, ...(pageId ? [pageId] : [])]);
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

  setOperationStatus(id: number, status: 'cancelling' | 'failed' | 'conflict'): void {
    this.db.prepare('UPDATE wiki_operations SET status = ? WHERE id = ?').run(status, id);
  }

  markReverted(id: number): void {
    this.db.prepare("UPDATE wiki_operations SET reverted_at = datetime('now') WHERE id = ?").run(id);
  }

  markUnreviewedReverted(folder: string, pageId: string): void {
    this.db.prepare(
      "UPDATE wiki_operations SET reverted_at = datetime('now') WHERE folder = ? AND page_id = ? AND auto = 1 AND reviewed_at IS NULL AND reverted_at IS NULL",
    ).run(folder, pageId);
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
