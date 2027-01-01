import { describe, expect, it, vi } from 'vitest';
import { openDatabase } from '../../shared/db/Database';
import { SqliteExecutionLogRepository } from './SqliteExecutionLogRepository';

describe('the execution log of a task that is gone', () => {
  it('takes the entry of a loop or a timer that outlived its task without failing', () => {
    const db = openDatabase(':memory:');
    const warn = vi.spyOn(console, 'warn').mockImplementation(() => {});
    const logs = new SqliteExecutionLogRepository(db);

    expect(logs.append({ taskId: 999, runId: 999 }, 1, 'command', { type: 'activity_extend' })).toBe(false);

    expect(logs.findByTask(999)).toEqual([]);
    expect(warn).toHaveBeenCalledTimes(1);
    warn.mockRestore();
    db.close();
  });
});
