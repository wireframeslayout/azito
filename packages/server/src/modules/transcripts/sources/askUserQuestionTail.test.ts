import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { MAX_ANSWERED_IDS, MAX_UNANSWERED_CALLS } from './TranscriptSource';
import { ASK_USER_QUESTION_TAIL_BYTES, readAskUserQuestionTail, scanAskUserQuestionTail } from './askUserQuestionTail';

const line = (value: unknown): string => JSON.stringify(value);
const use = (id: string, name = 'AskUserQuestion') => line({ type: 'assistant', message: { content: [{ type: 'tool_use', id, name, input: { questions: [{ question: 'q', options: [] }] } }] } });
const result = (id: string) => line({ type: 'user', message: { content: [{ type: 'tool_result', tool_use_id: id, content: 'x' }] } });

const sidechain = (text: string): string => text.replace(/^\{/, '{"isSidechain":true,');
const ids = (tail: ReturnType<typeof scanAskUserQuestionTail>): string[] => (tail.unanswered ?? []).map((call) => call.toolUseId);

describe('scanAskUserQuestionTail', () => {
  it('finds no question in a text without AskUserQuestion calls', () => {
    const tail = scanAskUserQuestionTail([use('toolu_1', 'Bash'), result('toolu_1')].join('\n'));
    expect(tail.unanswered).toEqual([]);
  });

  it('lists the calls without a result in execution order, and reports every result seen', () => {
    const tail = scanAskUserQuestionTail([use('toolu_1'), result('toolu_1'), use('toolu_2'), use('toolu_3')].join('\n'));
    expect(tail.answeredIds).toEqual(['toolu_1']);
    expect(ids(tail)).toEqual(['toolu_2', 'toolu_3']);
  });

  it('keeps both calls of one message in order, so the first (the one running) can be told from the second', () => {
    const message = line({ type: 'assistant', message: { content: [
      { type: 'tool_use', id: 'toolu_A', name: 'AskUserQuestion', input: {} },
      { type: 'tool_use', id: 'toolu_B', name: 'AskUserQuestion', input: {} },
    ] } });
    expect(ids(scanAskUserQuestionTail(message))).toEqual(['toolu_A', 'toolu_B']);
  });

  it('finds the answer even when other lines (even unparsable ones) are around it', () => {
    const tail = scanAskUserQuestionTail([use('toolu_1'), '{"type":"ai-title"', 'garbage', result('toolu_1'), line({ type: 'mode' })].join('\n'));
    expect(tail).toEqual({ answeredIds: ['toolu_1'], unanswered: [], truncated: false });
  });

  it('reports a result whose call line is not in the window (the answer line alone closes it)', () => {
    expect(scanAskUserQuestionTail(result('toolu_OLD'))).toEqual({ answeredIds: ['toolu_OLD'], unanswered: [], truncated: false });
  });

  it('does not take a mention of the tool name inside text for a call', () => {
    const text = line({ type: 'assistant', message: { content: [{ type: 'text', text: 'I will use "tool_use" AskUserQuestion next' }] } });
    expect(scanAskUserQuestionTail(text).unanswered).toEqual([]);
  });

  it('does not count a sub-agent\'s call (isSidechain) as a question of the main conversation: main A then sidechain B leaves A', () => {
    const tail = scanAskUserQuestionTail([use('toolu_A'), sidechain(use('toolu_B'))].join('\n'));
    expect(ids(tail)).toEqual(['toolu_A']);
  });

  it('does not take a sub-agent\'s result for the answer of the main conversation\'s call', () => {
    const tail = scanAskUserQuestionTail([use('toolu_A'), sidechain(result('toolu_A'))].join('\n'));
    expect(tail.answeredIds).toEqual([]);
    expect(ids(tail)).toEqual(['toolu_A']);
  });

  it('takes a tool_use only from an assistant row and a tool_result only from a user row', () => {
    const userCall = line({ type: 'user', message: { content: [{ type: 'tool_use', id: 'toolu_X', name: 'AskUserQuestion', input: {} }] } });
    const assistantResult = line({ type: 'assistant', message: { content: [{ type: 'tool_result', tool_use_id: 'toolu_A', content: 'x' }] } });
    const tail = scanAskUserQuestionTail([use('toolu_A'), userCall, assistantResult].join('\n'));
    expect(ids(tail)).toEqual(['toolu_A']);
    expect(tail.answeredIds).toEqual([]);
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
    expect(ids(read(`${use('toolu_1')}\n`))).toEqual(['toolu_1']);
  });

  it('does not read the cut first line of a window, and does not see a call older than the window', () => {
    const filler = line({ type: 'attachment', data: 'x'.repeat(1000) });
    const old = `${use('toolu_OLD')}\n`;
    const padding = `${filler}\n`.repeat(Math.ceil(ASK_USER_QUESTION_TAIL_BYTES / (filler.length + 1)) + 2);
    const tail = read(`${old}${padding}${use('toolu_NEW')}\n`);
    expect(ids(tail)).toEqual(['toolu_NEW']);
    expect(tail.answeredIds).toEqual([]);
  });

  it('closes with the answer line alone: the call is outside the window, the result is inside, after a huge line', () => {
    const huge = line({ type: 'user', message: { content: [{ type: 'text', text: 'x'.repeat(ASK_USER_QUESTION_TAIL_BYTES) }] } });
    const tail = read(`${use('toolu_A')}\n${huge}\n${result('toolu_A')}\n`);
    expect(tail.answeredIds).toEqual(['toolu_A']);
    expect(tail.unanswered).toEqual([]);
  });

  describe('the caps on the lists', () => {
    const calls = (count: number, prefix = 'toolu_Q'): string => Array.from({ length: count }, (_, i) => use(`${prefix}${i}`)).join('\n');
    const results = (count: number): string => Array.from({ length: count }, (_, i) => result(`toolu_R${i}`)).join('\n');

    it('says the open list was cut when more than the cap are open, and still tells the held one\'s state apart from the cut', () => {
      const tail = scanAskUserQuestionTail(calls(MAX_UNANSWERED_CALLS + 1), 'toolu_Q0');
      expect(tail.truncated).toBe(true);
      expect(ids(tail)).not.toContain('toolu_Q0');
      expect(tail.held).toBe('unanswered');
    });

    it('says the answered list was cut when more than the cap are answered, and still reports the oldest answered held ID as answered', () => {
      const tail = scanAskUserQuestionTail(results(MAX_ANSWERED_IDS + 1), 'toolu_R0');
      expect(tail.truncated).toBe(true);
      expect(tail.answeredIds).not.toContain('toolu_R0');
      expect(tail.held).toBe('answered');
    });

    it('is not truncated at exactly the caps', () => {
      expect(scanAskUserQuestionTail(`${calls(MAX_UNANSWERED_CALLS)}\n${results(MAX_ANSWERED_IDS)}`).truncated).toBe(false);
    });

    it('reports the held ID as unknown when neither its call nor its result is in the window, and says nothing of it when none is held', () => {
      expect(scanAskUserQuestionTail(use('toolu_OTHER'), 'toolu_HELD').held).toBe('unknown');
      expect(scanAskUserQuestionTail(use('toolu_OTHER'))).not.toHaveProperty('held');
    });

    it('reports a held call whose result is in the window as answered, whatever else is open', () => {
      expect(scanAskUserQuestionTail(`${use('toolu_A')}\n${use('toolu_B')}\n${result('toolu_A')}`, 'toolu_A').held).toBe('answered');
    });
  });
});
