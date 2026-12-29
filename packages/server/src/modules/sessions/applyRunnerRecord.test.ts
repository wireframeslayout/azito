import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { openDatabase, type SqliteDatabase } from '../../shared/db/Database';
import { claudeReader } from '../../shared/sessionRunner/harness/claudeEvents';
import { harnessReader } from '../../shared/sessionRunner/harness/harnessReaders';
import { shortened } from '../../runner/outputRecords';
import { applyRunnerRecord, type RecordStores } from './applyRunnerRecord';
import { SessionRequests } from './requests/SessionRequests';
import { SqliteRequestRepository } from './requests/SqliteRequestRepository';
import { SqliteSessionRepository } from './SqliteSessionRepository';
import { SqliteTurnRepository } from './SqliteTurnRepository';

let db: SqliteDatabase;
let stores: RecordStores;
let id: number;
let seq: number;

beforeEach(() => {
  db = openDatabase(':memory:');
  db.prepare("INSERT INTO projects (id, name) VALUES (1, 'p')").run();
  stores = { sessions: new SqliteSessionRepository(db), turns: new SqliteTurnRepository(db), requests: new SessionRequests(new SqliteRequestRepository(db), () => 'claude'), readerOf: harnessReader };
  id = stores.sessions.create({
    projectId: 1, serverName: 'local', taskId: null, harness: 'claude', harnessSessionId: 'h', cwd: '/w', configDir: null,
    model: null, effort: null, permissionMode: 'bypassPermissions',
  }).id;
  seq = 0;
});

afterEach(() => db.close());

const apply = (source: 'claude' | 'runner', data: Record<string, unknown>): void => {
  seq += 1;
  applyRunnerRecord(stores, stores.sessions.find(id)!, { seq, source, data });
};
const lastResult = () => stores.sessions.find(id)!.lastResult;

describe('the last result of a conversation', () => {
  it('is that of its latest turn, with the start of the reply only', () => {
    apply('claude', { type: 'result', is_error: false, result: '𠮷'.repeat(600), user_message_uuids: [] });
    expect(lastResult()).toEqual({ end: 'completed', reason: null, reply: '𠮷'.repeat(500) });
    apply('claude', { type: 'result', is_error: true, errors: ['boom'] });
    expect(lastResult()).toEqual({ end: 'failed', reason: 'boom', reply: '' });
  });

  it('is broken when claude ends in a turn of its own or with background work', () => {
    apply('claude', { type: 'result', is_error: false, result: 'ok' });
    apply('runner', { type: 'claude_exit' });
    expect(lastResult()).toMatchObject({ end: 'completed' });
    apply('runner', { type: 'claude_exit', selfTurn: true });
    expect(lastResult()).toEqual({ end: 'broken', reason: 'claude_exited', reply: '' });
    apply('claude', { type: 'result', is_error: false, result: 'ok' });
    apply('runner', { type: 'claude_exit', background: ['tests'] });
    expect(lastResult()).toMatchObject({ end: 'broken' });
  });
});

describe('a permission request of a conversation', () => {
  const suggestions = [{ type: 'addRules', behavior: 'allow', rules: [{ toolName: 'Bash', ruleContent: 'ls *' }] }];

  it('offers nothing of its suggestions where the harness is one this version does not have', () => {
    apply('claude', { type: 'control_request', request_id: 'r', request: { subtype: 'can_use_tool', tool_name: 'Bash', input: {}, permission_suggestions: suggestions } });
    expect(stores.requests.list(id)[0]).toMatchObject({ canAllowForSession: true });
    const later = new SessionRequests(new SqliteRequestRepository(db), () => 'other');
    expect(later.list(id)[0]).toMatchObject({ tool: 'Bash', canAllowForSession: false, sessionAllowance: null });
  });
});

describe('processes a runner could not end', () => {
  const notices = () => stores.turns.latest(id)!.notices;

  beforeEach(() => stores.turns.record({ id: 'm1', sessionId: id, generation: 1, kind: 'user', body: 'hi' }));

  it('are named on the latest turn, also from a record that was shortened', () => {
    apply('runner', shortened(claudeReader, 'runner', { type: 'processes_maybe_left', pids: [11, 12] }));
    expect(notices()).toEqual([{ kind: 'processes_maybe_left', pids: [11, 12] }]);
  });

  it('are passed over where an earlier runner shortened the record to one without their IDs', () => {
    apply('runner', { truncated: true, type: 'processes_maybe_left' });
    expect(notices()).toEqual([]);
    expect(stores.turns.cursor(id, 1)).toBe(seq);
  });
});

