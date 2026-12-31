import type { SqliteDatabase } from '../../shared/db/Database';
import type { Automation, AutomationSettings } from './Automation';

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
        max_parallel = ?, approved_fingerprint = NULL, enabled = 0, paused_reason = NULL, next_at = NULL, rev = rev + 1, updated_at = datetime('now')
      WHERE id = ? AND rev = ?
    `).run(...columnsOf(settings), id, rev).changes > 0;
  }

  delete(id: number): void {
    this.db.prepare('DELETE FROM automations WHERE id = ?').run(id);
  }
}
