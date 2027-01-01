import { describe, expect, it } from 'vitest';
import { carryOver, choicesOf, type CarryFacts, type PreviousWork } from './carryOver';

const done: PreviousWork = { done: true, sameFingerprint: true, ranSince: false, committedSince: false, mergedIn: true, mergeOnly: true };
const facts = (before: Partial<PreviousWork> | null, choice?: CarryFacts['choice'], worktree = true): CarryFacts => (
  { before: before && { ...done, ...before }, worktree, choice }
);

describe('carryOver', () => {
  it.each<[string, CarryFacts, string, string | null]>([
    ['in and unchanged', facts({}), 'carry', null],
    ['in, done again on request', facts({}, 'redo'), 'continue', null],
    ['in, with another request', facts({ sameFingerprint: false }), 'carry', null],
    ['in, run since, not said', facts({ ranSince: true }), 'choose', 'item_choice_required'],
    ['in, run since, carried', facts({ ranSince: true }, 'carry'), 'carry', null],
    ['in, run since, done again', facts({ ranSince: true }, 'redo'), 'continue', null],
    ['in, committed to since, not said', facts({ committedSince: true }), 'choose', 'item_choice_required'],
    ['in, committed to since, carried', facts({ committedSince: true }, 'carry'), 'carry', null],
    ['taken off the parent, committed to since', facts({ mergedIn: false, committedSince: true }), 'continue', null],
    ['taken off the parent', facts({ mergedIn: false }), 'merge', null],
    ['taken off the parent, changed', facts({ mergedIn: false, sameFingerprint: false }), 'continue', null],
    ['taken off the parent, run since', facts({ mergedIn: false, ranSince: true }), 'continue', null],
    ['taken off the parent, not as it was', facts({ mergedIn: false, mergeOnly: false }), 'continue', null],
    ['taken off the parent, done again', facts({ mergedIn: false }, 'redo'), 'continue', null],
    ['taken off the parent, no worktree', facts({ mergedIn: false }, undefined, false), 'new', null],
    ['not done', facts({ done: false, mergedIn: false }), 'continue', null],
    ['not done, no worktree', facts({ done: false, mergedIn: false }, undefined, false), 'new', null],
    ['not done, carried', facts({ done: false, mergedIn: false }, 'carry'), 'continue', 'item_choice_invalid'],
    ['not in the batch before, with a worktree', facts(null), 'choose', 'item_previous_worktree'],
    ['not in the batch before, gone on in', facts(null, 'continue'), 'continue', null],
    ['not in the batch before, with nothing', facts(null, undefined, false), 'new', null],
    ['nothing to go on in', facts(null, 'continue', false), 'new', 'item_choice_invalid'],
  ])('%s', (_name, given, verdict, refused) => {
    expect(carryOver(given)).toMatchObject({ verdict, refused });
  });

  it('says how it differs from what was taken in', () => {
    expect(carryOver(facts({ sameFingerprint: false, ranSince: true, mergedIn: false })).changed)
      .toEqual(['fingerprint', 'ran_since', 'merge_missing']);
  });

  it.each<[string, CarryFacts, string[]]>([
    ['in and unchanged', facts({}), ['redo']],
    ['in, run since', facts({ ranSince: true }), ['carry', 'redo']],
    ['taken off the parent', facts({ mergedIn: false }), ['redo']],
    ['taken off the parent, changed', facts({ mergedIn: false, sameFingerprint: false }), []],
    ['not done', facts({ done: false, mergedIn: false }), []],
    ['not in the batch before, with a worktree', facts(null), ['continue']],
    ['not in the batch before, with nothing', facts(null, undefined, false), []],
  ])('offers what changes something: %s', (_name, given, choices) => {
    expect(choicesOf(given)).toEqual(choices);
  });
});
