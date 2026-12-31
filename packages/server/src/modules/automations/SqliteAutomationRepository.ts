import type { SqliteDatabase } from '../../shared/db/Database';
import type { Automation, AutomationSettings, PausedReason } from './Automation';

interface AutomationRow {
  id: number;
  thread_id: number;
  project_id: number;
  name: string;
  workflow: string;
  default_profile: string;
  server_name: string | null;
  base_branch: string | null;
  trigger_json: string;
  target_json: string;
  max_parallel: number;
  enabled: number;
  paused_reason: string | null;
  rev: number;
  created_at: string;
  updated_at: string;
}

function toAutomation(row: AutomationRow): Automation {
  return {
    id: row.id,
    threadId: row.thread_id,
    projectId: row.project_id,
    name: row.name,
    workflow: row.workflow,
    defaultProfile: row.default_profile,
    serverName: row.server_name,
    baseBranch: row.base_branch,
    trigger: JSON.parse(row.trigger_json) as Automation['trigger'],
    target: JSON.parse(row.target_json) as Automation['target'],
    maxParallel: row.max_parallel,
    enabled: row.enabled === 1,
    pausedReason: row.paused_reason,
    rev: row.rev,
    createdAt: row.created_at,
    updatedAt: row.updated_at,
  };
}

const columnsOf = (settings: AutomationSettings) => [
  settings.name, settings.workflow, settings.defaultProfile, settings.serverName, settings.baseBranch,
  JSON.stringify(settings.trigger), JSON.stringify(settings.target), settings.maxParallel,
];

export class SqliteAutomationRepository {
  constructor(private readonly db: SqliteDatabase) {}

  transaction<T>(work: () => T): T {
    return this.db.transaction(work)();
  }

  insert(threadId: number, projectId: number, settings: AutomationSettings): Automation {
    const made = this.db.prepare(`
      INSERT INTO automations (thread_id, project_id, name, workflow, default_profile, server_name, base_branch, trigger_json, target_json, max_parallel)
      VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?, ?)
    `).run(threadId, projectId, ...columnsOf(settings));
    return this.find(Number(made.lastInsertRowid))!;
  }

  find(id: number): Automation | null {
    const row = this.db.prepare('SELECT * FROM automations WHERE id = ?').get(id) as AutomationRow | undefined;
    return row ? toAutomation(row) : null;
  }

  list(filter: { projectId?: number; threadId?: number } = {}): Automation[] {
    const conditions: string[] = [];
    const params: number[] = [];
    if (filter.projectId !== undefined) {
      conditions.push('project_id = ?');
      params.push(filter.projectId);
    }
    if (filter.threadId !== undefined) {
      conditions.push('thread_id = ?');
      params.push(filter.threadId);
    }
    const where = conditions.length > 0 ? `WHERE ${conditions.join(' AND ')}` : '';
    const rows = this.db.prepare(`SELECT * FROM automations ${where} ORDER BY id`).all(...params) as AutomationRow[];
    return rows.map(toAutomation);
  }

  /** Writes the settings if `rev` is current, and takes back what was approved of the ones before. */
  update(id: number, rev: number, settings: AutomationSettings): boolean {
    return this.db.prepare(`
      UPDATE automations SET name = ?, workflow = ?, default_profile = ?, server_name = ?, base_branch = ?, trigger_json = ?, target_json = ?,
        max_parallel = ?, approved_fingerprint = NULL, approved_view_json = NULL, approved_at = NULL, enabled = 0, paused_reason = NULL,
        next_at = NULL, rev = rev + 1, updated_at = datetime('now')
      WHERE id = ? AND rev = ?
    `).run(...columnsOf(settings), id, rev).changes > 0;
  }

  /** What the clock looks at: the automations that are on. */
  enabledIds(): number[] {
    return this.db.prepare('SELECT id FROM automations WHERE enabled = 1 ORDER BY id').pluck().all() as number[];
  }

  nextAt(id: number): string | null {
    return (this.db.prepare('SELECT next_at FROM automations WHERE id = ?').pluck().get(id) as string | null | undefined) ?? null;
  }

  setNextAt(id: number, nextAt: string): void {
    this.db.prepare('UPDATE automations SET next_at = ? WHERE id = ? AND enabled = 1').run(nextAt, id);
  }

  /** Which approval it is on, or was last on: every turning on is a new one. */
  approvalNo(id: number): number {
    return this.db.prepare('SELECT approval_no FROM automations WHERE id = ?').pluck().get(id) as number;
  }

  /** How often a person has turned it off: a turning on asked for before the latest one gives way to it. */
  offNo(id: number): number {
    return this.db.prepare('SELECT off_no FROM automations WHERE id = ?').pluck().get(id) as number;
  }

  /** Turns it on by what was approved. False when `rev` or `offNo` is not current, or the thread was put away. */
  approve(id: number, rev: number, offNo: number, approval: { fingerprint: string; view: string; at: string; nextAt: string | null }): boolean {
    return this.db.prepare(`
      UPDATE automations SET enabled = 1, paused_reason = NULL, failures = 0, approved_fingerprint = ?, approved_view_json = ?, approved_at = ?,
        next_at = ?, approval_no = approval_no + 1, read_failures = 0, read_retry_at = NULL, last_checked_at = NULL, updated_at = datetime('now')
      WHERE id = ? AND rev = ? AND off_no = ? AND EXISTS (SELECT 1 FROM tasks t WHERE t.id = automations.thread_id AND t.archived_at IS NULL)
    `).run(approval.fingerprint, approval.view, approval.at, approval.nextAt, id, rev, offNo).changes > 0;
  }

  approvedFingerprint(id: number): string | null {
    return (this.db.prepare('SELECT approved_fingerprint FROM automations WHERE id = ?').pluck().get(id) as string | null | undefined) ?? null;
  }

  /** Kept apart from `Automation`: only who may see a preview is given it. */
  approved(id: number): { view: string; at: string } | null {
    return (this.db.prepare('SELECT approved_view_json AS view, approved_at AS at FROM automations WHERE id = ? AND approved_view_json IS NOT NULL')
      .get(id) as { view: string; at: string } | undefined) ?? null;
  }

  /** Turned off by a person: what was approved goes with it. */
  turnOff(id: number): void {
    this.db.prepare(`UPDATE automations SET enabled = 0, paused_reason = NULL, approved_fingerprint = NULL, approved_view_json = NULL,
      approved_at = NULL, next_at = NULL, off_no = off_no + 1, updated_at = datetime('now') WHERE id = ?`).run(id);
  }

  /** Turned off by the hub. What was approved stays, to be compared with. False when it was not on. */
  pause(id: number, reason: PausedReason): boolean {
    return this.db.prepare(`UPDATE automations SET enabled = 0, paused_reason = ?, approved_fingerprint = NULL, next_at = NULL,
      updated_at = datetime('now') WHERE id = ? AND enabled = 1`).run(reason, id).changes > 0;
  }

  /** Counts one more failure in a row and resolves with how many there are. */
  countFailure(id: number): number {
    return this.db.prepare('UPDATE automations SET failures = failures + 1 WHERE id = ? RETURNING failures').pluck().get(id) as number;
  }

  resetFailures(id: number): void {
    this.db.prepare('UPDATE automations SET failures = 0 WHERE id = ?').run(id);
  }

  delete(id: number): void {
    this.db.prepare('DELETE FROM automations WHERE id = ?').run(id);
  }
}
