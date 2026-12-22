import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { ASK_USER_QUESTION_TAIL_BYTES, readAskUserQuestionTail, scanAskUserQuestionTail } from './askUserQuestionTail';

const line = (value: unknown): string => JSON.stringify(value);
const use = (id: string, name = 'AskUserQuestion') => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { questions: [{ question: 'q', options: [] }] } }] } });
const result = (id: string) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x' }] } });

describe('scanAskUserQuestionTail', () => {
  it('finds nothing in a text without AskUserQuestion calls', () => {
    expect(scanAskUserQuestionTail([use('toolu_1', 'Bash'), result('toolu_1')].join('\n'))).toEqual({ answeredIds: [], open: null });
  });

  it('names the last call without a result as the open one, and the calls with a result as answered', () => {
    const tail = scanAskUserQuestionTail([use('toolu_1'), result('toolu_1'), use('toolu_2'), use('toolu_3')].join('\n'));
    expect(tail.answeredIds).toEqual(['toolu_1']);
    expect(tail.open?.toolUseId).toBe('toolu_3');
  });

  it('finds the answer even when other lines (even unparsable ones) are around it', () => {
    const tail = scanAskUserQuestionTail([use('toolu_1'), '{"type":"ai-title"', 'garbage', result('toolu_1'), line({ type: 'mode' })].join('\n'));
    expect(tail).toEqual({ answeredIds: ['toolu_1'], open: null });
  });

  it('does not take a mention of the tool name inside text for a call', () => {
    const text = line({ type: 'assistant', message: { content: [{ type: 'text', text: 'I will use "tool_use" AskUserQuestion next' }] } });
    expect(scanAskUserQuestionTail(text)).toEqual({ answeredIds: [], open: null });
  });
});

describe('readAskUserQuestionTail', () => {
  let dir: string | undefined;
  afterEach(() => { if (dir) fs.rmSync(dir, { recursive: true, force: true }); dir = undefined; });

  const read = (content: string) => {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'askq-tail-'));
    const file = path.join(dir, 's.jsonl');
    fs.writeFileSync(file, content);
    const fd = fs.openSync(file, 'r');
    try { return readAskUserQuestionTail(fd, fs.fstatSync(fd).size); } finally { fs.closeSync(fd); }
  };

  it('reads a small file whole', () => {
    expect(read(`${use('toolu_1')}\n`).open?.toolUseId).toBe('toolu_1');
  });

  it('does not read the cut first line of a window, and does not see a call older than the window', () => {
    const filler = line({ type: 'attachment', data: 'x'.repeat(1000) });
    const old = `${use('toolu_OLD')}\n`;
    const padding = `${filler}\n`.repeat(Math.ceil(ASK_USER_QUESTION_TAIL_BYTES / (filler.length + 1)) + 2);
    const tail = read(`${old}${padding}${use('toolu_NEW')}\n`);
    expect(tail.open?.toolUseId).toBe('toolu_NEW');
    expect(tail.answeredIds).toEqual([]);
  });
});
