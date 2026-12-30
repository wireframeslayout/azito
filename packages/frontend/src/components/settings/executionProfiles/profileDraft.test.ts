import { describe, expect, it } from 'vitest';
import { blankDraft, changeBody, createBody, differingFields, modelFor, rebase, type ProfileDraft } from './profileDraft';

const base: ProfileDraft = { ...blankDraft(), name: 'a', label: 'A', model: 'not-listed' };

describe('profileDraft', () => {
  it('sends only what was changed, so an unlisted model is left as it is', () => {
    expect(changeBody(base, { ...base, label: ' B ' })).toEqual({ label: 'B' });
    expect(changeBody(base, { ...base, model: '', effort: 'high' })).toEqual({ model: null, effort: 'high' });
  });

  it('leaves empty argument fields out', () => {
    expect(createBody({ ...base, extraArgs: ['--a', ' ', ''] }).extraArgs).toEqual(['--a']);
  });

  it('keeps what was changed here on top of what changed elsewhere', () => {
    const current = { ...base, label: 'theirs', effort: 'low' as const };
    const merged = rebase(base, { ...base, label: 'mine' }, current);
    expect(merged).toMatchObject({ label: 'mine', effort: 'low' });
    expect(differingFields(current, merged)).toEqual(['label']);
  });

  it('drops a model the harness does not have, and says which', () => {
    const models = [{ id: 'm1' }];
    expect(modelFor('m1', models)).toEqual({ model: 'm1', dropped: null });
    expect(modelFor('', models)).toEqual({ model: '', dropped: null });
    expect(modelFor('opus', models)).toEqual({ model: '', dropped: 'opus' });
  });
});
