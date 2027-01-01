import { describe, expect, it } from 'vitest';
import { buildIssueUrl, issueRefKey, parseSourceRef } from './issueRef';

describe('the issue a task is from', () => {
  it('is read from `owner/repo#12`', () => {
    expect(parseSourceRef('acme/app#12')).toEqual({ owner: 'acme', repo: 'app', number: 12 });
    expect(buildIssueUrl('github', 'acme/app#12')).toBe('https://github.com/acme/app/issues/12');
  });

  it('is read from the issue\'s URL, which is the link as it is', () => {
    for (const url of ['https://git.example.com/group/team/app/-/issues/12', 'https://github.com/acme/app/issues/12']) {
      expect(parseSourceRef(url)).toMatchObject({ repo: 'app', number: 12 });
      expect(buildIssueUrl('gitlab', url)).toBe(url);
    }
    expect(parseSourceRef('https://git.example.com/group/team/app/-/issues/12')!.owner).toBe('group/team');
  });

  it('is nothing for another text', () => {
    for (const text of ['12', 'https://github.com/acme/app/pull/12', 'javascript:alert(1)//a/b/issues/1']) {
      expect(parseSourceRef(text)).toBeNull();
      expect(buildIssueUrl('github', text)).toBeNull();
    }
  });

  it('is found by either way of writing it', () => {
    expect(issueRefKey('https://github.com/Acme/App/issues/12')).toBe(issueRefKey('acme/app#12'));
    expect(issueRefKey('acme/app#13')).not.toBe(issueRefKey('acme/app#12'));
  });
});
