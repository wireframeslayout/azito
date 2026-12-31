// @vitest-environment jsdom
import type { TFunction } from 'i18next';
import { beforeAll, describe, expect, it } from 'vitest';
import i18n from '../../../i18n';
import { contents, previewOf } from '../testAutomations';
import { changesBetween } from './approvedChanges';

let t: TFunction<'automations'>;
beforeAll(async () => {
  await i18n.changeLanguage('en');
  t = i18n.getFixedT('en', 'automations');
});

describe('changesBetween', () => {
  it('finds nothing between a view and itself', () => {
    expect(changesBetween(t, previewOf(), previewOf())).toEqual([]);
  });

  it('names the skill whose text changed, with what it said before and now', () => {
    const changes = changesBetween(t, previewOf(), previewOf({ contents: contents('Look once') }));
    expect(changes.map((change) => [change.kind, change.name])).toEqual([['skill', 'plan-skill']]);
    expect(changes[0].before).toContain('Look twice');
    expect(changes[0].after).toContain('Look once');
  });

  it('tells what was added and removed, and a changed step, secret and key of the repository', () => {
    const now = contents();
    now.modules = [{ name: 'rules', body: 'x' }];
    now.skills = [];
    now.steps = [{ id: 'plan', label: 'Plan', verify: 'none' }];
    now.secretNames = [];
    const repository = { id: 1, provider: 'github', url: null, owner: 'o', repoName: 'r', tokenSummary: 'abc' };
    const changes = changesBetween(t, 
      previewOf({ issueRepository: repository }),
      previewOf({ contents: now, issueRepository: { ...repository, tokenSummary: 'def' } }),
    );
    expect(changes.map((change) => change.kind)).toEqual(['step', 'skill', 'module', 'secrets', 'issueRepository']);
    expect(changes.find((change) => change.kind === 'skill')!.after).toBe('');
    expect(changes.find((change) => change.kind === 'module')!.before).toBe('');
  });

  it('names fields and values as a person reads them', () => {
    const now = contents();
    now.profiles = [{ ...now.profiles[0], permissionMode: 'default', extraArgsCount: 2 }];
    const [change] = changesBetween(t, previewOf(), previewOf({ contents: now }));
    expect(change.after).toContain('Permissions: asks before running commands');
    expect(change.after).toContain('Extra arguments: 2');
    expect(change.after).not.toMatch(/permissionMode|extraArgsCount/);
  });
});
