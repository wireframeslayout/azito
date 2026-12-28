import fs from 'fs';
import os from 'os';
import path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ClaudeTranscriptSource } from '../transcripts/sources/ClaudeTranscriptSource';
import { LocalTranscriptSource } from '../transcripts/sources/LocalTranscriptSource';
import { mayHaveSchedules } from './scheduledInRecord';

const ID = '11111111-1111-4111-8111-111111111111';
const said = (text: string) => `${JSON.stringify({ type: 'user', uuid: `u-${text}`, message: { role: 'user', content: text } })}\n`;
const used = (name: string) => `${JSON.stringify({
  type: 'assistant', uuid: `a-${name}`, message: { role: 'assistant', content: [{ type: 'tool_use', id: `t-${name}`, name, input: {} }] },
})}\n`;

let root: string;
let file: string;
const warn = vi.fn();
/** Reads of a few lines at most, so that a record takes several. */
const source = () => new LocalTranscriptSource(new ClaudeTranscriptSource(root, { incrementalReadMaxBytes: 400 }));
const has = (from: number) => mayHaveSchedules(source(), ID, from, warn);

beforeEach(() => {
  root = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-scheduled-'));
  fs.mkdirSync(path.join(root, 'project'));
  file = path.join(root, 'project', `${ID}.jsonl`);
  warn.mockReset();
});
afterEach(() => fs.rmSync(root, { recursive: true, force: true }));

describe('mayHaveSchedules', () => {
  it('finds a CronCreate that is several reads into the record', async () => {
    fs.writeFileSync(file, `${said('a').repeat(8)}${used('CronCreate')}${said('b')}`);
    await expect(has(0)).resolves.toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('looks only at what is after the offset', async () => {
    const before = used('CronCreate');
    fs.writeFileSync(file, `${before}${said('a').repeat(8)}${used('CronList')}`);
    await expect(has(Buffer.byteLength(before))).resolves.toBe(false);
    await expect(has(0)).resolves.toBe(true);
  });

  it.each([
    ['there is no record', null, 0],
    ['the record is shorter than it was', said('a'), 10_000],
  ])('is true, and says why, when %s', async (_name, content, from) => {
    if (content !== null) fs.writeFileSync(file, content);
    await expect(has(from)).resolves.toBe(true);
    expect(warn).toHaveBeenCalledTimes(1);
  });

  it('finds a CronCreate behind a line that is longer than a read', async () => {
    fs.writeFileSync(file, `${said('x'.repeat(1000))}${used('CronCreate')}`);
    await expect(has(0)).resolves.toBe(true);
    expect(warn).not.toHaveBeenCalled();
  });

  it('is true when a reader cannot get past a line', async () => {
    const stuck = async (_id: string, offset?: number) => ({ entries: [], nextOffset: offset ?? 100, truncated: false, startOffset: 0, hasOlder: false });
    await expect(mayHaveSchedules({ readSession: stuck }, ID, 0, warn)).resolves.toBe(true);
    expect(warn).toHaveBeenCalledWith('the record cannot be read past byte 0');
  });

  it('is true when the record cannot be asked for', async () => {
    await expect(mayHaveSchedules({ readSession: () => Promise.reject(new Error('unreachable')) }, ID, 0, warn)).resolves.toBe(true);
    expect(warn).toHaveBeenCalledWith('unreachable');
  });
});
