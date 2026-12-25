import { describe, expect, it } from 'vitest';
import { decideAutoApply, type AutoApplyInput } from './autoApply';
import type { PageContent } from './wikiTypes';

const page: PageContent = { title: 'Ports', kind: 'fact', source: 'docs', reviewedOn: '2026-12-01', locked: false, autoUpdated: false, body: 'a\nb\nc\n' };

function input(overrides: Partial<AutoApplyInput> = {}): AutoApplyInput {
  return {
    settings: { autoApplyEnabled: true, autoApplyMaxLines: 10 },
    scopeType: 'project',
    current: page,
    seen: page,
    proposed: { ...page, body: 'a\nB\nc\n' },
    blocked: false,
    otherPendingOnPage: false,
    sameTitleElsewhere: false,
    conflict: 'none',
    possibleSecret: false,
    ...overrides,
  };
}

const lines = (n: number, prefix: string): string => Array.from({ length: n }, (_, i) => `${prefix}${i}`).join('\n') + '\n';

describe('decideAutoApply', () => {
  it('lets a small body change of an existing project fact page through', () => {
    expect(decideAutoApply(input())).toEqual([]);
  });

  it.each<[string, Partial<AutoApplyInput>, string]>([
    ['the setting is off', { settings: { autoApplyEnabled: false, autoApplyMaxLines: 10 } }, 'auto_apply_disabled'],
    ['the global wiki', { scopeType: 'global' }, 'global_scope'],
    ['a new page', { current: null, seen: null }, 'new_page'],
    ['a page no person has seen', { seen: null }, 'never_seen'],
    ['a page where a change was refused', { blocked: true }, 'auto_blocked_on_page'],
    ['a rule page', { current: { ...page, kind: 'rule' }, seen: { ...page, kind: 'rule' }, proposed: { ...page, kind: 'rule', body: 'x\n' } }, 'not_a_fact_page'],
    ['a procedure page', { current: { ...page, kind: 'procedure' } }, 'not_a_fact_page'],
    ['a caution page', { current: { ...page, kind: 'caution' } }, 'not_a_fact_page'],
    ['a change of kind', { proposed: { ...page, kind: 'rule', body: 'a\nB\nc\n' } }, 'attributes_changed'],
    ['a change of title', { proposed: { ...page, title: 'Other', body: 'a\nB\nc\n' } }, 'attributes_changed'],
    ['a change of source', { proposed: { ...page, source: 'elsewhere', body: 'a\nB\nc\n' } }, 'attributes_changed'],
    ['a change of the lock', { proposed: { ...page, locked: true, body: 'a\nB\nc\n' } }, 'attributes_changed'],
    ['a change of the review date', { proposed: { ...page, reviewedOn: '2026-12-25', body: 'a\nB\nc\n' } }, 'attributes_changed'],
    ['attributes that differ from the seen ones', { seen: { ...page, title: 'Before' } }, 'attributes_changed'],
    ['no change of the body', { proposed: page }, 'body_unchanged'],
    ['an emptied page', { proposed: { ...page, body: '' } }, 'body_emptied'],
    ['11 lines more than were seen', { proposed: { ...page, body: page.body + lines(11, 'n') } }, 'too_many_lines'],
    ['one line on top of 10 unseen ones', { current: { ...page, body: page.body + lines(10, 'n') }, proposed: { ...page, body: page.body + lines(11, 'n') } }, 'too_many_lines'],
    ['6 rewritten lines (12 changed)', { current: { ...page, body: lines(6, 'o') }, seen: { ...page, body: lines(6, 'o') }, proposed: { ...page, body: lines(6, 'n') } }, 'too_many_lines'],
    ['one enormous line', { proposed: { ...page, body: `a\n${'long '.repeat(500)}\nc\n` } }, 'too_many_characters'],
    ['another proposal waiting on the page', { otherPendingOnPage: true }, 'other_proposal_pending'],
    ['the same title elsewhere', { sameTitleElsewhere: true }, 'same_title_exists'],
    ['a conflict the proposer reports', { conflict: 'yes' }, 'conflict_reported'],
    ['a proposer who cannot tell', { conflict: 'unknown' }, 'conflict_unknown'],
    ['what looks like a secret', { possibleSecret: true }, 'possible_secret'],
  ])('leaves %s to a person', (_name, overrides, reason) => {
    expect(decideAutoApply(input(overrides))).toContain(reason);
  });

  it('allows exactly the line limit', () => {
    expect(decideAutoApply(input({ proposed: { ...page, body: page.body + lines(10, 'n') } }))).toEqual([]);
  });
});
