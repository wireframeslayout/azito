import type { SqliteDatabase } from '../../../shared/db/Database';

/** How the reading of an automation's issues has gone. */
export interface IssueReadState {
  lastCheckedAt: string | null;
  /** Nothing is read before this time. */
  retryAt: string | null;
  failures: number;
}

/** What an automation has read of its issues and which of them it has dealt with. */
export class SqliteAutomationIssueRepository {
  constructor(private readonly db: SqliteDatabase) {}

  /** The keys taken, with why. */
  seen(automationId: number): Map<string, 'baseline' | 'fired'> {
    const rows = this.db.prepare('SELECT source_key AS key, why FROM automation_seen WHERE automation_id = ?')
      .all(automationId) as Array<{ key: string; why: 'baseline' | 'fired' }>;
    return new Map(rows.map(({ key, why }) => [key, why]));
  }

  /** The repository and labels the baseline was last made for. */
  baselineTarget(automationId: number): string | null {
    return this.db.prepare('SELECT baseline_target FROM automations WHERE id = ?').pluck().get(automationId) as string | null;
  }

  /**
   * Leaves `keys` out of what will be taken. A baseline made for another target is dropped first; what was dealt with
   * stays. Called inside the transaction of the approval.
   */
  writeBaseline(automationId: number, target: string, keys: string[]): void {
    if (this.baselineTarget(automationId) !== target) {
      this.db.prepare("DELETE FROM automation_seen WHERE automation_id = ? AND why = 'baseline'").run(automationId);
      this.db.prepare('UPDATE automations SET baseline_target = ? WHERE id = ?').run(target, automationId);
    }
    const insert = this.db.prepare("INSERT OR IGNORE INTO automation_seen (automation_id, source_key, why) VALUES (?, ?, 'baseline')");
    for (const key of keys) insert.run(automationId, key);
  }

  readState(automationId: number): IssueReadState {
    return this.db.prepare(`SELECT last_checked_at AS lastCheckedAt, read_retry_at AS retryAt, read_failures AS failures
      FROM automations WHERE id = ?`).get(automationId) as IssueReadState;
  }

  noteRead(automationId: number, at: string): void {
    this.db.prepare('UPDATE automations SET last_checked_at = ?, read_retry_at = NULL, read_failures = 0 WHERE id = ?')
      .run(at, automationId);
  }

  /** Resolves with how many reads in a row have failed. */
  noteReadFailure(automationId: number, at: string, retryAt: string): number {
    return this.db.prepare(`UPDATE automations SET last_checked_at = ?, read_retry_at = ?, read_failures = read_failures + 1
      WHERE id = ? RETURNING read_failures`).pluck().get(at, retryAt, automationId) as number;
  }

  /** A provider asked to be left alone, seen by another read than the watch's. */
  holdReads(automationId: number, retryAt: string): void {
    this.db.prepare('UPDATE automations SET read_retry_at = ? WHERE id = ?').run(retryAt, automationId);
  }
}
