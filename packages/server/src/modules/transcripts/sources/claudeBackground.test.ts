// Read from a real record (Claude Code 2.1.358): three background shells (one ends during a turn, one is stopped with
// TaskStop, one goes on) and one background agent that ends while nothing else runs.
import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { claudeBackgroundTasks } from './claudeBackground';

const lines = fs.readFileSync(path.join(__dirname, '../../sessions/terminal/fixtures/claude-2.1.358-background-tasks.jsonl'), 'utf8')
  .split('\n').filter(Boolean);
const [A, B, C] = ['Background job: sleep 6 then echo A', 'Background job: sleep 200 then echo B', 'Background job: sleep 300 then echo C'];
const AGENT = 'Run sleep 8 and reply OK';
const kind = (line: string) => (JSON.parse(line) as { type: string }).type;

let dir: string;
beforeEach(() => { dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-bg-')); });
afterEach(() => fs.rmSync(dir, { recursive: true, force: true }));

function read(record: string[], since = 0) {
  const file = path.join(dir, 'record.jsonl');
  fs.writeFileSync(file, record.join('\n') + '\n');
  return claudeBackgroundTasks(file, since);
}
const running = (record: string[], since?: number) => read(record, since).running.sort();

const said = (record: object) => JSON.stringify({ timestamp: '2026-12-28T22:00:00.000Z', ...record });
const call = (id: string, name: string, input: object) => said({ type: 'assistant', message: { role: 'assistant', content: [{ type: 'tool_use', id, name, input }] } });
const result = (id: string, content: string, toolUseResult?: object) => said({ type: 'user', toolUseResult, message: { role: 'user', content: [{ type: 'tool_result', tool_use_id: id, content }] } });

describe('what still runs in the background', () => {
  it('has all three shells once they are started', () => {
    expect(running(lines.slice(0, 9))).toEqual([A, B, C].sort());
  });

  it.each(['queue-operation', 'attachment'])('takes a shell that ended during a turn as ended from its %s line alone', (form) => {
    expect(running(lines.slice(0, 15).filter((line, i) => i < 9 || i === 10 || kind(line) === form))).toEqual([B, C]);
  });

  it('drops the one stopped with TaskStop and has the agent that was started', () => {
    expect(running(lines.slice(0, 24))).toEqual([C, AGENT].sort());
  });

  it('takes the agent as ended from the line of its own', () => {
    expect(running(lines.filter((line) => kind(line) !== 'queue-operation' || !line.includes('ad00c79856da42a62')))).toEqual([C]);
  });

  it('has an agent that was asked to go on running again', () => {
    const more = [...lines, call('t9', 'SendMessage', { to: 'ad00c79856da42a62', message: 'once more' }), result('t9', 'sent')];

    expect(running(more)).toEqual([C, AGENT].sort());
  });

  it('leaves out what an earlier process started', () => {
    expect(running(lines, Date.parse('2026-12-29T00:00:00Z'))).toEqual([]);
  });

  it('cannot tell of a launch that gives no ID', () => {
    const launch = [call('t1', 'Agent', { run_in_background: 'true' }), result('t1', 'ok')];

    expect(read(launch)).toEqual({ running: [], unidentified: true });
  });

  it('names a task by its description or its tool, never by its command', () => {
    const launch = [call('t1', 'Bash', { command: 'curl -H "Authorization: secret"', run_in_background: true }), result('t1', 'Command running in background with ID: x.', { backgroundTaskId: 'x' })];

    expect(running(launch)).toEqual(['Bash']);
  });
});
