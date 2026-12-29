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

    expect(read(launch)).toMatchObject({ running: [], unidentified: true });
  });

  it('names a task by its description or its tool, never by its command', () => {
    const launch = [call('t1', 'Bash', { command: 'curl -H "Authorization: secret"', run_in_background: true }), result('t1', 'Command running in background with ID: x.', { backgroundTaskId: 'x' })];

    expect(running(launch)).toEqual(['Bash']);
  });

  it('counts a workflow and a monitor as started', () => {
    const launch = [
      call('t1', 'Workflow', { script: 's' }), result('t1', 'Workflow launched in background. Task ID: w1', { status: 'async_launched', taskId: 'w1' }),
      call('t2', 'Monitor', { description: 'watch' }), result('t2', 'ok', { taskId: 'm1', timeoutMs: 1000, persistent: false }),
    ];

    expect(running(launch)).toEqual(['Workflow', 'watch']);
  });

  it('cannot tell of a background launch that says so only in words', () => {
    expect(read([call('t1', 'Workflow', {}), result('t1', 'Workflow launched in background.')])).toMatchObject({ unidentified: true });
  });

  it('has a foreground agent that was asked to go on running', () => {
    const done = [call('t1', 'Agent', { description: 'look' }), result('t1', 'done', { agentId: 'a1', status: 'completed' })];

    expect(running(done)).toEqual([]);
    expect(running([...done, call('t2', 'SendMessage', { to: 'a1' }), result('t2', 'sent')])).toEqual(['look']);
  });

  it('counts one end once, although lines of it come after the agent was asked to go on', () => {
    const notification = '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>';
    const record = [
      call('t1', 'Agent', { description: 'look' }), result('t1', 'launched', { agentId: 'a1', status: 'async_launched' }),
      said({ type: 'queue-operation', operation: 'enqueue', content: notification }),
      call('t2', 'SendMessage', { to: 'a1' }), result('t2', 'sent'),
      said({ type: 'queue-operation', operation: 'remove', content: notification }),
      said({ type: 'attachment', attachment: { type: 'queued_command', commandMode: 'task-notification', prompt: notification } }),
    ];

    expect(running(record)).toEqual(['look']);
  });
});

describe('whether the record ends in the middle of a turn', () => {
  const reply = (stopReason: string | null, block: object = { type: 'text', text: 'x' }) => said({ type: 'assistant', message: { role: 'assistant', stop_reason: stopReason, content: [block] } });
  const user = (content: unknown, extra: object = {}) => said({ type: 'user', message: { role: 'user', content }, ...extra });
  const midTurn = (...record: string[]) => read(record).midTurn;

  it('does not where the last reply ended the turn', () => {
    expect(midTurn(user('hi'), reply('end_turn'))).toBe(false);
    expect(midTurn(...lines)).toBe(false);
  });

  it('does where a message waits, a tool is asked for, or a reply has not said how it ends', () => {
    expect(midTurn(user('hi'))).toBe(true);
    expect(midTurn(user('hi'), reply('tool_use'))).toBe(true);
    expect(midTurn(user('hi'), reply(null))).toBe(true);
  });

  it('does not after an interrupt or the output of a command of its own', () => {
    expect(midTurn(user('hi'), reply('tool_use'), user([{ type: 'text', text: '[Request interrupted by user for tool use]' }]))).toBe(false);
    expect(midTurn(reply('end_turn'), user('<command-name>/model</command-name>'), user('<local-command-stdout>ok</local-command-stdout>'))).toBe(false);
  });

  it('does not for what an earlier process left unfinished', () => {
    expect(read([user('hi')], Date.parse('2026-12-29T00:00:00Z')).midTurn).toBe(false);
  });

  const version = (v: string, stopReason: string | null, type: string) => said({
    type: 'assistant', version: v, message: { role: 'assistant', stop_reason: stopReason, content: [{ type, text: 'x' }] },
  });

  it.each([
    ['a shell command and its output', [user('<bash-input>ls</bash-input>'), user('<bash-stdout>a</bash-stdout><bash-stderr></bash-stderr>')]],
    ['a slash command that prints nothing', [user('<command-name>/vim</command-name>')]],
    ['the summary of a compaction', [user('This session is being continued…', { isCompactSummary: true })]],
    ['a reply cut off at the context window', [version('2.1.358', 'model_context_window_exceeded', 'text')]],
    ['a finished reply of a version that writes no reason', [version('2.1.50', null, 'text')]],
  ])('does not after %s', (_name, record) => {
    expect(midTurn(user('hi'), reply('end_turn'), ...record)).toBe(false);
  });

  it('does where a command sends a prompt, or a reply without a reason is not known to be finished', () => {
    expect(midTurn(user('<command-message>review</command-message><command-name>/review</command-name>'), user('Review the diff', { isMeta: true }))).toBe(true);
    expect(midTurn(user('hi'), version('2.1.358', null, 'text'))).toBe(true);
    expect(midTurn(user('hi'), version('2.1.50', null, 'thinking'))).toBe(true);
  });
});

describe('an agent asked for in the background', () => {
  it('has ended where its call was answered with the result', () => {
    const record = [call('t1', 'Agent', { run_in_background: true }), result('t1', 'done', { agentId: 'a1', status: 'completed' })];

    expect(read(record)).toMatchObject({ running: [], unidentified: false });
  });

  it('counts a second end that reads like the first', () => {
    const notification = '<task-notification>\n<task-id>a1</task-id>\n<status>completed</status>\n</task-notification>';
    const queue = (operation: string) => said({ type: 'queue-operation', operation, content: notification });
    const record = [
      call('t1', 'Agent', { description: 'look' }), result('t1', 'launched', { agentId: 'a1', status: 'async_launched' }),
      queue('enqueue'), queue('remove'), call('t2', 'SendMessage', { to: 'a1' }), result('t2', 'sent'),
    ];

    expect(running(record)).toEqual(['look']);
    expect(running([...record, queue('enqueue'), queue('remove')])).toEqual([]);
  });
});
