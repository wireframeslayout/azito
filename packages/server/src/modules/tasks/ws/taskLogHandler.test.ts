import { EventEmitter } from 'node:events';
import { describe, expect, it } from 'vitest';
import type { WebSocket } from 'ws';
import { webSockets } from '@azito/contract';
import { handleTaskLogStream } from './taskLogHandler';
import { webSocketMessageIssues } from '../../../shared/http/contractIssues';

describe('handleTaskLogStream', () => {
  it('sends the log there is and each new entry as the contract describes them', () => {
    const sent: string[] = [];
    const ws = { OPEN: 1, readyState: 1, send: (frame: string) => sent.push(frame), on: () => {} };
    const events = new EventEmitter();
    const stored = { id: 1, taskId: 2, unitId: 3, type: 'output', content: 'x', createdAt: 'c' };
    handleTaskLogStream(ws as unknown as WebSocket, 2, { events } as never, { findByTask: () => [stored] } as never);
    events.emit('log', { taskId: 2, unitId: 3, type: 'status_change', content: { status: 'running' }, createdAt: 'c' });
    events.emit('log', { taskId: 9, unitId: 3, type: 'output', content: '', createdAt: 'c' });
    expect(sent).toHaveLength(2);
    expect(sent.flatMap((frame) => webSocketMessageIssues(webSockets['task-logs'], 'serverMessage', frame))).toEqual([]);
  });
});
