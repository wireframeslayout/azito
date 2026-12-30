// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { draftOfAnswer, noteLeft, onceLeft, saysNothing, sentAnswer, splitAnswer, withChoice, withComment, writtenHere } from './draftAnswer';
import { confirmation } from './testing';

const item = confirmation(1);
const [yes] = item.choices;

describe('a draft', () => {
  it('is sent as the choice, with a note that says something', () => {
    const chosen = withChoice(undefined, item, yes, undefined)!;
    expect(sentAnswer(chosen)).toEqual(yes.answer);
    expect(sentAnswer(withComment(chosen, item, '  \n')!)).toEqual(yes.answer);
    expect(sentAnswer(withComment(chosen, item, 'why')!)).toEqual({ ...yes.answer, comment: 'why' });
    expect(sentAnswer(withComment(undefined, item, 'why')!)).toEqual({ action: 'comment', comment: 'why' });
  });

  it('keeps the key its choice is worded by', () => {
    const worded = { ...yes, labelKey: 'done' as const };
    expect(withChoice(undefined, item, worded, undefined)).toMatchObject({ labelKey: 'done' });
    expect(draftOfAnswer({ ...item, choices: [worded] }, '1', worded.answer)).toMatchObject({ labelKey: 'done' });
  });

  it('takes a new ID once what it says changed', () => {
    const sent = { ...withChoice(undefined, item, yes, undefined)!, holdId: 'id', accepted: true };
    expect(withChoice(sent, item, yes, undefined)).toMatchObject({ holdId: 'id', accepted: true });
    expect(withComment(sent, item, 'why')).toMatchObject({ holdId: null, accepted: false });
  });

  it('stays on the content it was begun on while it is written, and moves when chosen again', () => {
    const later = confirmation(1, { rev: '2' });
    const begun = withComment(undefined, item, 'w')!;
    expect(withComment(begun, later, 'why')!.rev).toBe('1');
    expect(withChoice(begun, later, yes, undefined)).toMatchObject({ rev: '2', comment: 'w' });
  });

  it('is nothing once neither a choice nor a note is left, an emptied note once its field is left', () => {
    const emptied = withComment(withComment(undefined, item, 'w')!, item, '')!;
    expect(emptied).toMatchObject({ rev: '1', comment: '' });
    expect(onceLeft(emptied, false)).toBeNull();
    // Over an answer that came back it stays, so that the note of that answer does not show again.
    expect(onceLeft(emptied, true)).toEqual({ ...emptied, erased: true });
    expect(saysNothing(emptied)).toBe(true);
    expect(saysNothing(onceLeft(emptied, true)!)).toBe(false);
    expect(withComment(onceLeft(emptied, true)!, item, 'again')!.erased).toBeUndefined();
    expect(withChoice(withChoice(undefined, item, yes, undefined)!, item, null, undefined)).toBeNull();
    expect(withComment(undefined, item, '')).toBeNull();
  });

  it('leaves its note when the answer is done away with', () => {
    const chosen = withChoice(undefined, item, yes, undefined)!;
    expect(noteLeft(chosen)).toBeNull();
    expect(noteLeft({ ...chosen, comment: 'why', holdId: 'id' })).toMatchObject({ choiceId: null, comment: 'why', rev: '1', holdId: null });
    // Taking the choice away is no new look at what is asked.
    expect(withChoice({ ...chosen, comment: 'why' }, confirmation(1, { rev: '2' }), null, undefined)).toMatchObject({ rev: '1' });
  });

  it('is written on as this tab shows it where the kept one stands on other content', () => {
    const here = withComment(undefined, item, 'mine')!;
    const same = { ...here, comment: 'theirs' };
    expect(writtenHere(here, same)).toBe(same);
    expect(writtenHere(here, { ...here, rev: '2' })).toBe(here);
    expect(writtenHere(here, undefined)).toMatchObject({ rev: '1', choiceId: null, comment: 'mine' });
    expect(writtenHere(undefined, same)).toBe(same);
  });

  it('is made again from an answer the hub gave back', () => {
    expect(splitAnswer({ action: 'comment', comment: 'c' })).toEqual({ choice: null, comment: 'c' });
    expect(draftOfAnswer(item, '1', { ...yes.answer, comment: 'c' })).toMatchObject({ choiceId: 'yes', comment: 'c' });
    expect(draftOfAnswer(item, '1', { action: 'choose', optionId: 'other' })).toBeNull();
    // The choice is gone from the item: the note and the rev of the answer stay.
    expect(draftOfAnswer(item, '9', { action: 'choose', optionId: 'other', comment: 'c' })).toMatchObject({ choiceId: null, comment: 'c', rev: '9' });
  });
});
