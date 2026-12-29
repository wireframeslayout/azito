import { describe, expect, it } from 'vitest';
import type { AddReferenceBody } from '@azito/contract';
import { issueRow, pullRequestRow } from '../../../shared/db/migrations/118_thread_references';
import { automaticIssueTarget, automaticPullRequestTarget, normalizeTarget } from './referenceTarget';

// Written so that the text does not look like `scheme://user@host`, while `new URL` reads credentials from it.
const DISGUISED = [
  'https:u:secret@github.com',
  'https:/u:secret@github.com',
  'https:\\\\u:secret@github.com',
  'ht\ttps://u:secret@github.com',
  '\u0001https://u:secret@github.com',
  'https:/secret@github.com',
];

const url = (kind: 'issue' | 'pull_request' | 'url', value: string): AddReferenceBody => ({ kind, target: { url: value } });
const keyOf = (input: AddReferenceBody): string => normalizeTarget(input).key;

describe('normalizeTarget', () => {
  it('sees one issue however it is written, ignoring case, a trailing slash and what follows #', () => {
    const fromRef = normalizeTarget({ kind: 'issue', target: { provider: 'github', ref: 'Owner/Repo#12' } });
    expect(fromRef).toEqual({
      kind: 'issue',
      target: { url: 'https://github.com/Owner/Repo/issues/12', provider: 'github', ref: 'Owner/Repo#12' },
      key: 'github.com/owner/repo#12',
    });
    expect(keyOf(url('issue', 'https://GitHub.com/owner/repo/issues/12/#issuecomment-1'))).toBe(fromRef.key);
    expect(keyOf(url('issue', 'https://github.com/owner/repo/issues/012?tab=x'))).toBe(fromRef.key);
    expect(keyOf(url('url', 'http://github.com/OWNER/REPO/issues/12'))).toBe(fromRef.key);
  });

  it('turns the URL of an issue or a pull request into that kind', () => {
    expect(normalizeTarget(url('url', 'https://github.com/o/r/pull/3'))).toMatchObject({ kind: 'pull_request', target: { ref: 'o/r#3' } });
    expect(normalizeTarget(url('url', 'https://gitlab.example.com/g/sub/r/-/merge_requests/4'))).toMatchObject({
      kind: 'pull_request', key: 'gitlab.example.com/g/sub/r#4',
    });
    expect(normalizeTarget(url('url', 'https://gitlab.com/g/r/merge_requests/4'))).toMatchObject({ kind: 'pull_request' });
    expect(normalizeTarget(url('url', 'https://gitlab.com/g/sub/r/-/issues/5'))).toMatchObject({
      kind: 'issue', target: { provider: 'gitlab', ref: 'g/sub/r#5' },
    });
    expect(normalizeTarget(url('url', 'https://ghe.example.com:8443/o/r/issues/5'))).toMatchObject({
      kind: 'issue', target: { provider: null }, key: 'ghe.example.com:8443/o/r#5',
    });
  });

  it('keeps a GitLab ref apart from any URL, as its host is unknown', () => {
    expect(normalizeTarget({ kind: 'issue', target: { provider: 'gitlab', ref: 'G/R#1' } })).toEqual({
      kind: 'issue', target: { url: null, provider: 'gitlab', ref: 'G/R#1' }, key: 'gitlab:g/r#1',
    });
  });

  it('compares other URLs by their whole href', () => {
    expect(normalizeTarget(url('url', 'HTTPS://Example.com/a#one'))).toEqual({
      kind: 'url', target: { url: 'https://example.com/a#one' }, key: 'https://example.com/a#one',
    });
    expect(keyOf(url('url', 'https://example.com/a#two'))).not.toBe(keyOf(url('url', 'https://example.com/a#one')));
  });

  it.each([
    url('url', 'javascript:alert(1)'),
    url('url', 'ftp://example.com/a'),
    url('url', 'not a url'),
    url('url', 'https://user:secret@example.com/a'),
    url('url', 'https://token@example.com/a'),
    url('issue', 'https://github.com/o/r/pull/3'),
    url('pull_request', 'https://github.com/o/r/issues/3'),
    url('pull_request', 'https://example.com/'),
    { kind: 'issue', target: { provider: 'github', ref: 'repo#1' } } satisfies AddReferenceBody,
    { kind: 'file', target: { projectId: 1, serverName: 'local', path: 'relative/a.txt' } } satisfies AddReferenceBody,
  ])('refuses %j', (input) => {
    expect(() => normalizeTarget(input)).toThrow(expect.objectContaining({ code: 'invalid_target' }));
  });

  it.each(DISGUISED)('refuses credentials however the URL is written: %j', (origin) => {
    for (const input of [url('url', `${origin}/a`), url('issue', `${origin}/o/r/issues/1`), url('pull_request', `${origin}/o/r/pull/1`)]) {
      expect(() => normalizeTarget(input)).toThrow(expect.objectContaining({ code: 'invalid_target' }));
    }
  });

  it.each([
    'https://github.com/o/r/pull/3/files',
    'https://github.com/o/r/pull/3/commits/',
    'https://github.com/o/r/pull/3/checks?check_run_id=1',
  ])('reads a page inside a pull request as that pull request: %s', (page) => {
    expect(normalizeTarget(url('url', page))).toMatchObject({ kind: 'pull_request', key: 'github.com/o/r#3' });
    expect(normalizeTarget(url('pull_request', page))).toMatchObject({ key: 'github.com/o/r#3' });
  });

  it.each(['diffs', 'commits', 'pipelines'])('reads the %s page of a merge request as that merge request', (page) => {
    expect(keyOf(url('url', `https://gitlab.com/g/r/-/merge_requests/4/${page}`))).toBe('gitlab.com/g/r#4');
  });

  it('keeps a page of an unknown site that its query tells apart as a URL', () => {
    expect(normalizeTarget(url('url', 'https://example.com/a/b/issues/1?view=x'))).toMatchObject({
      kind: 'url', key: 'https://example.com/a/b/issues/1?view=x',
    });
    expect(normalizeTarget(url('url', 'https://example.com/a/b/issues/1'))).toMatchObject({ kind: 'issue' });
    expect(normalizeTarget(url('url', 'https://gitlab.example.com/a/b/-/issues/1?view=x'))).toMatchObject({ kind: 'issue' });
    expect(normalizeTarget(url('url', 'https://gitlab.com/a/b/issues/1?view=x'))).toMatchObject({ kind: 'issue' });
  });

  it('keys the other kinds by every part of their target', () => {
    expect(keyOf({ kind: 'file', target: { projectId: 1, serverName: 'local', path: '/a' } })).toBe('[1,"local","/a"]');
    expect(keyOf({ kind: 'file', target: { projectId: 1, serverName: 'win', path: 'C:\\a' } })).toBe('[1,"win","C:\\\\a"]');
    expect(keyOf({ kind: 'storage', target: { projectId: 1, key: 'a/b' } })).toBe('[1,"a/b"]');
    expect(keyOf({ kind: 'wiki', target: { projectId: null, pageId: 'p' } })).toBe('[null,"p"]');
    expect(keyOf({ kind: 'thread', target: { threadId: 3 } })).toBe('3');
    expect(keyOf({ kind: 'window', target: { number: 12 } })).toBe('12');
  });
});

const ISSUE_SAMPLES: [source: string, sourceRef: string][] = [
  ['github', 'o/r#1'],
  ['github', 'O/R#1'],
  ['gitlab', 'g/sub/r#2'],
  ['local', 'o/r#1'],
  ['github', 'something else'],
  ['github', 'https://github.com/o/r/issues/9#x'],
  ['github', 'https://github.com/o/r/pull/9'],
  ['github', 'https://u:secret@github.com/o/r/issues/9?token=x'],
  ['local', 'javascript:alert(1)'],
  ...DISGUISED.flatMap((origin): [string, string][] => [['github', `${origin}/o/r/issues/9`], ['github', `${origin}/x`]]),
];

const PR_SAMPLES = [
  'https://github.com/o/r/pull/3',
  'https://gitlab.example.com/sub/g/r/-/merge_requests/4',
  'https://GitHub.com/O/R/pull/3/',
  'https://github.com/o/r/issues/3',
  'https://u:secret@github.com/o/r/pull/3?token=x',
  'ssh://u:secret@example.com/o/r',
  'javascript:alert(1)',
  'made by hand',
  'https://github.com/o/r/pull/3/files',
  'https://gitlab.com/g/r/-/merge_requests/4/diffs',
  'https://example.com/a/b/pull/1?view=x',
  ...DISGUISED.flatMap((origin) => [`${origin}/o/r/pull/3`, `${origin}/x`]),
];

describe('automatic targets', () => {
  it.each(ISSUE_SAMPLES)('migration 118 reads the issue (%s, %s) as the application does', (source, sourceRef) => {
    expect(issueRow(source, sourceRef)).toEqual(automaticIssueTarget(source, sourceRef));
  });

  it.each(PR_SAMPLES)('migration 118 reads the pull request %s as the application does', (prUrl) => {
    expect(pullRequestRow(prUrl)).toEqual(automaticPullRequestTarget(prUrl));
  });

  it.each(DISGUISED)('stores no credential from %j', (origin) => {
    const made = [
      automaticIssueTarget('github', `${origin}/o/r/issues/9`),
      automaticIssueTarget('github', `${origin}/x?token=t`),
      automaticPullRequestTarget(`${origin}/o/r/pull/3`),
      automaticPullRequestTarget(`${origin}/x`),
    ];
    expect(JSON.stringify(made)).not.toMatch(/secret|token/);
    expect(made[2]).toMatchObject({ target: { url: 'https://github.com/o/r/pull/3' }, key: 'github.com/o/r#3' });
  });

  it('keeps what cannot be read as written, without a link or a credential', () => {
    expect(automaticIssueTarget('github', 'something else')).toEqual({
      kind: 'issue', target: { url: null, provider: null, ref: 'something else' }, key: 'raw:something else',
    });
    expect(automaticPullRequestTarget('javascript:alert(1)').target).toEqual({ url: null, ref: 'javascript:alert(1)' });
    expect(JSON.stringify(automaticPullRequestTarget('https://u:secret@example.com/x?token=t'))).not.toMatch(/secret|token/);
  });
});
