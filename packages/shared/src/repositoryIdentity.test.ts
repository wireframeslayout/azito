import { describe, expect, it } from 'vitest';
import { repositoryIdentityChanged } from './repositoryIdentity';

const before = { url: 'https://github.com/acme/repo.git', provider: 'github', owner: null, repoName: null };

describe('repositoryIdentityChanged', () => {
  it.each([
    ['another spelling of the same remote', { url: 'git@github.com:acme/repo' }],
    ['owner and name left empty', { owner: '', repoName: '' }],
  ])('keeps the credential for %s', (_what, change) => {
    expect(repositoryIdentityChanged(before, { ...before, ...change })).toBe(false);
  });

  it.each([
    ['another host', { url: 'https://example.com/acme/repo' }],
    ['another kind', { provider: 'gitlab' }],
    ['another owner', { owner: 'other' }],
    ['plain HTTP', { url: 'http://github.com/acme/repo' }],
  ])('drops it for %s', (_what, change) => {
    expect(repositoryIdentityChanged(before, { ...before, ...change })).toBe(true);
  });
});
