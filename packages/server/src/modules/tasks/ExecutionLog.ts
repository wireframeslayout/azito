import type { RunRef } from '../runs/Run';

export type LogType = 'llm_request' | 'llm_response' | 'command' | 'output' | 'status_change' | 'user_comment';

export interface ExecutionLog {
  id: number;
  taskId: number | null;
  unitId: number;
  type: LogType;
  content: string;
  createdAt: string;
}

export interface IExecutionLogRepository {
  /** Adds a line to `run`'s record. Returns whether that run is still the task's current one. */
  append(run: RunRef, unitId: number, type: LogType, content: unknown): boolean;
  /** Every run's lines, as the task's screen shows them. */
  findByTask(taskId: number): ExecutionLog[];
  /** One run's lines: what that run can be continued from. */
  findByRun(run: RunRef): ExecutionLog[];
  findByUnit(unitId: number, limit?: number): ExecutionLog[];
}
