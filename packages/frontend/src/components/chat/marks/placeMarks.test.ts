import { describe, expect, it } from 'vitest';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';
import { placeMarks, positionsOf, type MarkPosition } from './placeMarks';

const at = (seconds: number) => new Date(Date.UTC(2027, 0, 2) + seconds * 1000).toISOString();
const entry = (uuid: string, type: TranscriptEntry['type'], seconds: number, more: Partial<TranscriptEntry> = {}): TranscriptEntry =>
  ({ uuid, type, timestamp: at(seconds), blocks: [], ...more });
const made = (id: number, seconds: number, kind: MarkPosition['kind'] = 'actions'): MarkPosition => ({ kind, id, at: at(seconds) });
const still = { closed: false, running: false };

/** The uuids in order, a row of marks as the ids it stands for. */
const shape = (entries: TranscriptEntry[]) => entries.map((each) => (each.threadMarks
  ? `marks ${each.threadMarks.actions.join(',')}/${each.threadMarks.subthreads.join(',')}` : each.uuid));

const talk = [
  entry('u1', 'user', 0), entry('a1', 'assistant', 10), entry('t1', 'tool', 12), entry('a2', 'assistant', 20, { turnEnd: true }),
  entry('u2', 'user', 100), entry('a3', 'assistant', 110, { turnEnd: true }),
];

describe('placeMarks', () => {
  it('puts one row after the reply in which things were made', () => {
    expect(shape(placeMarks(talk, [made(1, 11), made(2, 13, 'subthreads'), made(3, 15)], still)))
      .toEqual(['u1', 'a1', 't1', 'a2', 'marks 1,3/2', 'u2', 'a3']);
  });

  it('puts the row before what was said next where the reply has no end', () => {
    const cut = [entry('u1', 'user', 0), entry('a1', 'assistant', 10), entry('i', 'interrupted', 30), entry('u2', 'user', 100)];
    expect(shape(placeMarks(cut, [made(1, 11)], still))).toEqual(['u1', 'a1', 'i', 'marks 1/', 'u2']);
  });

  it('keeps the name of a row when something of the same second joins it', () => {
    const one = placeMarks(talk, [made(9, 11, 'subthreads')], still);
    const two = placeMarks(talk, [made(1, 11), made(9, 11, 'subthreads')], still);
    expect(two[4].uuid).toBe(one[4].uuid);
  });

  it('has one row where two things fall between the same two entries', () => {
    expect(shape(placeMarks(talk, [made(1, 15), made(2, 50)], still))).toEqual(['u1', 'a1', 't1', 'a2', 'marks 1,2/', 'u2', 'a3']);
  });

  it('puts what was made in the second the conversation began after the reply, not before it', () => {
    expect(shape(placeMarks(talk, [made(1, 0)], still))).toEqual(['u1', 'a1', 't1', 'a2', 'marks 1/', 'u2', 'a3']);
  });

  it('keeps the lines of one reply together', () => {
    const lines = [entry('u1', 'user', 0), entry('a1', 'assistant', 10, { turnEnd: true, messageId: 'm' }), entry('a2', 'assistant', 10, { turnEnd: true, messageId: 'm' })];
    expect(shape(placeMarks(lines, [made(1, 5)], still))).toEqual(['u1', 'a1', 'a2', 'marks 1/']);
  });

  it('puts nothing at the end while the conversation is at work', () => {
    const going = [...talk, entry('u3', 'user', 200), entry('a4', 'assistant', 210)];
    const result = placeMarks(going, [made(1, 11), made(2, 205)], { closed: false, running: true });
    expect(shape(result)).toEqual(['u1', 'a1', 't1', 'a2', 'marks 1/', 'u2', 'a3', 'u3', 'a4']);
  });

  it('puts a row at the end of an earlier record while the current conversation is at work', () => {
    const cut = [entry('u1', 'user', 0), entry('a1', 'assistant', 20)];
    expect(shape(placeMarks(cut, [made(1, 11)], { closed: true, running: true }))).toEqual(['u1', 'a1', 'marks 1/']);
  });

  it('leaves out what was made before what is read, and shows it once that is read', () => {
    const newest = talk.slice(4);
    expect(placeMarks(newest, [made(1, 11)], still)).toBe(newest);
    expect(shape(placeMarks(talk, [made(1, 11)], still))).toContain('marks 1/');
  });

  it('leaves out of an earlier conversation what was made after it', () => {
    expect(placeMarks(talk, [made(1, 500)], { closed: true, running: false })).toBe(talk);
  });

  it('does not let the dates go back', () => {
    const rows = placeMarks(talk, [made(1, 11)], still);
    expect(rows[4].timestamp).toBe(talk[3].timestamp);
  });

  it('is the same array where there is nothing to put', () => {
    expect(placeMarks(talk, [], still)).toBe(talk);
  });

  it('places 200 marks among 2,000 entries', () => {
    const long = Array.from({ length: 2000 }, (_, i) => entry(`e${i}`, i % 2 ? 'assistant' : 'user', i, i % 2 ? { turnEnd: true } : {}));
    const marks = Array.from({ length: 200 }, (_, i) => made(i + 1, i * 10));
    expect(placeMarks(long, marks, still)).toHaveLength(2200);
  });
});

describe('positionsOf', () => {
  it('takes what one conversation made, oldest first', () => {
    const marks = {
      actions: [{ id: 1, sessionId: 7, kind: 'todo' as const, state: 'open' as const, at: at(30) }, { id: 2, sessionId: 8, kind: 'todo' as const, state: 'open' as const, at: at(1) }],
      subthreads: [{ threadId: 9, sessionId: 7, title: 't', archived: false, at: at(10) }],
    };
    expect(positionsOf(marks, 7)).toEqual([made(9, 10, 'subthreads'), made(1, 30)]);
  });
});
