import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { codexSessionIdFromRolloutPath, isSubagentRolloutFile } from './CodexTranscriptSource';

const THREAD_A = '11111111-1111-4111-8111-111111111111';
const THREAD_B = '22222222-2222-4222-8222-222222222222';

let temp: string;

beforeEach(() => {
  temp = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-codex-rollout-meta-'));
});

afterEach(() => {
  fs.rmSync(temp, { recursive: true, force: true });
});

function writeMeta(name: string, payload: unknown): string {
  const file = path.join(temp, name);
  fs.writeFileSync(file, `${JSON.stringify({ type: 'session_meta', payload })}\n`);
  return file;
}

describe('codexSessionIdFromRolloutPath', () => {
  it('reads the thread id from a rollout file name and rejects other names', () => {
    expect(codexSessionIdFromRolloutPath(`/s/rollout-2026-12-28T00-00-00-${THREAD_A}.jsonl`)).toBe(THREAD_A);
    expect(codexSessionIdFromRolloutPath(`/s/rollout-2026-12-28T00-00-00-${THREAD_A}.jsonl (deleted)`)).toBeNull();
    expect(codexSessionIdFromRolloutPath('/s/notes.jsonl')).toBeNull();
  });
});

describe('isSubagentRolloutFile', () => {
  it('recognises the subagent metadata forms and leaves main or unreadable files alone', () => {
    expect(isSubagentRolloutFile(writeMeta(`rollout-2026-12-28T00-00-00-${THREAD_A}.jsonl`, {
      id: THREAD_A, thread_source: 'subagent', source: 'cli',
    }))).toBe(true);
    expect(isSubagentRolloutFile(writeMeta(`rollout-2026-12-28T00-00-00-${THREAD_B}.jsonl`, {
      id: THREAD_B, thread_source: 'user', source: { subagent: { thread_spawn: {} } },
    }))).toBe(true);
    expect(isSubagentRolloutFile(writeMeta('parent.jsonl', {
      id: THREAD_A, source: 'cli', parent_thread_id: THREAD_A,
    }))).toBe(true);

    expect(isSubagentRolloutFile(writeMeta('main.jsonl', {
      id: THREAD_A, thread_source: 'user', source: 'cli',
    }))).toBe(false);
    expect(isSubagentRolloutFile(writeMeta('newer-main.jsonl', { id: THREAD_A }))).toBe(false);
    const missing = path.join(temp, 'missing.jsonl');
    expect(isSubagentRolloutFile(missing)).toBe(false);
    fs.writeFileSync(missing, 'not json\n');
    expect(isSubagentRolloutFile(missing)).toBe(false);
  });
});
