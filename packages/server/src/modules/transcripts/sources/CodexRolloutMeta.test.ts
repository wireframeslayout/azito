import * as fs from 'node:fs';
import * as os from 'node:os';
import * as path from 'node:path';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { classifyCodexRolloutFile, codexSessionIdFromRolloutPath } from './CodexTranscriptSource';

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

describe('classifyCodexRolloutFile', () => {
  it('classifies main and subagent rollouts, one made by exec being main', () => {
    expect(classifyCodexRolloutFile(writeMeta('main.jsonl', {
      id: THREAD_A, thread_source: 'user', source: 'cli',
    }))).toBe('main');
    expect(classifyCodexRolloutFile(writeMeta('older-main.jsonl', { id: THREAD_A }))).toBe('main');

    expect(classifyCodexRolloutFile(writeMeta(`rollout-2026-12-28T00-00-00-${THREAD_A}.jsonl`, {
      id: THREAD_A, thread_source: 'subagent', source: 'cli',
    }))).toBe('excluded');
    expect(classifyCodexRolloutFile(writeMeta(`rollout-2026-12-28T00-00-00-${THREAD_B}.jsonl`, {
      id: THREAD_B, thread_source: 'user', source: { subagent: { thread_spawn: {} } },
    }))).toBe('excluded');
    expect(classifyCodexRolloutFile(writeMeta('parent.jsonl', {
      id: THREAD_A, source: 'cli', parent_thread_id: THREAD_A,
    }))).toBe('excluded');
    expect(classifyCodexRolloutFile(writeMeta('exec.jsonl', {
      id: THREAD_A, thread_source: 'user', source: 'exec',
    }))).toBe('main');
    expect(classifyCodexRolloutFile(writeMeta('exec-object.jsonl', {
      id: THREAD_A, source: { exec: {} },
    }))).toBe('main');
  });

  it('answers unknown when the first line is missing, truncated, too large or not session metadata', () => {
    expect(classifyCodexRolloutFile(path.join(temp, 'missing.jsonl'))).toBe('unknown');

    const invalid = path.join(temp, 'invalid.jsonl');
    fs.writeFileSync(invalid, 'not json\n');
    expect(classifyCodexRolloutFile(invalid)).toBe('unknown');

    const empty = path.join(temp, 'empty.jsonl');
    fs.writeFileSync(empty, '');
    expect(classifyCodexRolloutFile(empty)).toBe('unknown');

    const truncated = path.join(temp, 'truncated.jsonl');
    fs.writeFileSync(truncated, '{"type":"session_meta","payload":{"id":"x"');
    expect(classifyCodexRolloutFile(truncated)).toBe('unknown');

    const tooLarge = path.join(temp, 'too-large.jsonl');
    fs.writeFileSync(tooLarge, `${'x'.repeat(512 * 1024 + 10)}\n`);
    expect(classifyCodexRolloutFile(tooLarge)).toBe('unknown');

    const wrongType = path.join(temp, 'wrong-type.jsonl');
    fs.writeFileSync(wrongType, `${JSON.stringify({ type: 'turn_context', payload: {} })}\n`);
    expect(classifyCodexRolloutFile(wrongType)).toBe('unknown');

    const noPayload = path.join(temp, 'no-payload.jsonl');
    fs.writeFileSync(noPayload, `${JSON.stringify({ type: 'session_meta', payload: 'x' })}\n`);
    expect(classifyCodexRolloutFile(noPayload)).toBe('unknown');
  });
});
