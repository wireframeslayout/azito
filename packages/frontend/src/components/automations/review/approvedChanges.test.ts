import { describe, expect, it } from 'vitest';
import { contents, previewOf } from '../testAutomations';
import { changesBetween } from './approvedChanges';

describe('changesBetween', () => {
  it('finds nothing between a view and itself', () => {
    expect(changesBetween(previewOf(), previewOf())).toEqual([]);
  });

  it('names the skill whose text changed, with what it said before and now', () => {
    const changes = changesBetween(previewOf(), previewOf({ contents: contents('Look once') }));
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
    const changes = changesBetween(
      previewOf({ issueRepository: repository }),
      previewOf({ contents: now, issueRepository: { ...repository, tokenSummary: 'def' } }),
    );
    expect(changes.map((change) => change.kind)).toEqual(['step', 'skill', 'module', 'secrets', 'issueRepository']);
    expect(changes.find((change) => change.kind === 'skill')!.after).toBe('');
    expect(changes.find((change) => change.kind === 'module')!.before).toBe('');
  });
});
