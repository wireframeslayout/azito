import type { RunRef } from '../runs/Run';
import { runReplacedSql } from '../../shared/db/currentRun';
import type { SqliteDatabase } from '../../shared/db/Database';
import type { ExecutionLog, LogType, IExecutionLogRepository } from './ExecutionLog';

interface LogRow {
  id: number;
  task_id: number | null;
  unit_id: number;
  type: string;
  content: string | null;
  created_at: string;
}

export class SqliteExecutionLogRepository implements IExecutionLogRepository {
  private appendStmt;
  private byTaskStmt;
  private byRunStmt;
  private isReplacedStmt;
  private byUnitStmt;

  constructor(private db: SqliteDatabase) {
    // The subquery leaves a run that is gone as no run. Nothing is written for a task that is gone: what still works for it
    // (a loop, a timer) is not to fail on the foreign key.
    this.appendStmt = db.prepare(`INSERT INTO execution_log (task_id, unit_id, type, content, run_id)
      SELECT ?, ?, ?, ?, (SELECT id FROM runs WHERE id = ?) WHERE EXISTS (SELECT 1 FROM tasks WHERE id = ?)`);
    this.byRunStmt = db.prepare('SELECT * FROM execution_log WHERE run_id = ? ORDER BY created_at, id');
    this.isReplacedStmt = db.prepare(`SELECT ${runReplacedSql('?')} AS replaced`);
    this.byTaskStmt = db.prepare('SELECT * FROM execution_log WHERE task_id = ? ORDER BY created_at');
    this.byUnitStmt = db.prepare('SELECT * FROM execution_log WHERE unit_id = ? ORDER BY created_at DESC LIMIT ?');
  }

  append(run: RunRef, unitId: number, type: LogType, content: unknown): boolean {
    const serialized = typeof content === 'string' ? content : JSON.stringify(content);
    if (this.appendStmt.run(run.taskId, unitId, type, serialized, run.runId, run.taskId).changes === 0) {
      console.warn(`[execution-log] task ${run.taskId} is gone: a ${type} entry is not recorded`);
      return false;
    }
    return (this.isReplacedStmt.get(run.runId, run.runId) as { replaced: number }).replaced === 0;
  }

  findByRun(run: RunRef): ExecutionLog[] {
    return (this.byRunStmt.all(run.runId) as LogRow[]).map((r) => this.toEntity(r));
  }

  findByTask(taskId: number): ExecutionLog[] {
    return (this.byTaskStmt.all(taskId) as LogRow[]).map((r) => this.toEntity(r));
  }

  findByUnit(unitId: number, limit = 100): ExecutionLog[] {
    return (this.byUnitStmt.all(unitId, limit) as LogRow[]).map((r) => this.toEntity(r));
  }

  private toEntity(row: LogRow): ExecutionLog {
    return {
      id: row.id,
      taskId: row.task_id,
      unitId: row.unit_id,
      type: row.type as LogType,
      content: row.content ?? '',
      createdAt: row.created_at,
    };
  }
}
