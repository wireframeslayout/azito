import { isInternalWindowName } from '@azito/shared';
import { describe, expect, it } from 'vitest';
import { parseTaskResourceName, taskResourceName } from './resourceNames';
import { TaskTempFiles } from './os/taskTempFiles';

describe('names made from a task number', () => {
  it('carry the generation, and the older form is still read', () => {
    expect(taskResourceName(583)).toBe('g2-583');
    expect(parseTaskResourceName('g2-583')).toEqual({ taskId: 583, legacy: false });
    expect(parseTaskResourceName('task-583')).toEqual({ taskId: 583, legacy: true });
    expect(parseTaskResourceName('g2-583-x')).toBeNull();
    expect(isInternalWindowName('g2-583--ab12')).toBe(true);
    expect(isInternalWindowName('task-583--ab12')).toBe(true);
  });

  it('never start a temp file name the way the older version does for the same number', () => {
    const current = TaskTempFiles.prefixesForTask(583);
    const older = TaskTempFiles.legacyPrefixesForTask(583);
    expect(current.filter((name) => older.some((prefix) => name.startsWith(prefix)))).toEqual([]);
  });

  it('keep the pipe file name an agent that has not been updated accepts', () => {
    const files = new TaskTempFiles('/tmp', 'linux');
    const pipe = files.pipeFile({ type: 'local' }, `${taskResourceName(583)}-sig`, 1);
    // ManagedStreamFiles' rule, unchanged since before generations.
    expect(pipe.split('/').at(-1)).toMatch(/^azito-pipe-[A-Za-z0-9_-]+\.log$/);
  });
});
