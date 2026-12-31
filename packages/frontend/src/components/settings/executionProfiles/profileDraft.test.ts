import { describe, expect, it } from 'vitest';
import { blankDraft, changeBody, createBody, differingFields, draftOf, modelFor, rebase, type ExecutionProfile, type ProfileDraft } from './profileDraft';

const base: ProfileDraft = { ...blankDraft(), name: 'a', label: 'A', model: 'not-listed' };

describe('profileDraft', () => {
  it('sends only what was changed, so an unlisted model is left as it is', () => {
    expect(changeBody(base, { ...base, label: ' B ' })).toEqual({ label: 'B' });
    expect(changeBody(base, { ...base, model: '', effort: 'high' })).toEqual({ model: null, effort: 'high' });
  });

  it('leaves out the fields added here and left empty', () => {
    const added = (value: string) => ({ value, added: true });
    expect(createBody({ ...base, extraArgs: [added('--a'), added(' '), added('')] }).extraArgs).toEqual(['--a']);
  });

  it('keeps an empty argument the hub had when another one is edited', () => {
    const had = draftOf({ name: 'a', label: 'A', harness: 'claude', model: null, effort: null, permissionMode: 'default', extraArgs: ['--setting-sources', '', '--foo'] } as unknown as ExecutionProfile);
    const edited = { ...had, extraArgs: had.extraArgs.map((row, i) => (i === 2 ? { ...row, value: '--bar' } : row)) };
    expect(changeBody(had, edited)).toEqual({ extraArgs: ['--setting-sources', '', '--bar'] });
  });

  it('keeps what was changed here on top of what changed elsewhere', () => {
    const current = { ...base, label: 'theirs', effort: 'low' as const };
    const merged = rebase(['label'], { ...base, label: 'mine' }, current);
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
