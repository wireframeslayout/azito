// @vitest-environment jsdom
import { describe, expect, it } from 'vitest';
import { draftOfAnswer, sentAnswer, splitAnswer, withChoice, withComment } from './draftAnswer';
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

  it('is nothing once neither a choice nor a note is left', () => {
    expect(withComment(withComment(undefined, item, 'w')!, item, '')).toBeNull();
    expect(withChoice(withChoice(undefined, item, yes, undefined)!, item, null, undefined)).toBeNull();
    expect(withComment(undefined, item, '')).toBeNull();
  });

  it('is made again from an answer the hub gave back', () => {
    expect(splitAnswer({ action: 'comment', comment: 'c' })).toEqual({ choice: null, comment: 'c' });
    expect(draftOfAnswer(item, '1', { ...yes.answer, comment: 'c' })).toMatchObject({ choiceId: 'yes', comment: 'c' });
    expect(draftOfAnswer(item, '1', { action: 'choose', optionId: 'other' })).toBeNull();
  });
});
