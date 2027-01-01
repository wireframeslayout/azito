import { describe, expect, it, vi } from 'vitest';
import { GitProviderHttpError, type IssueProvenance, type RemoteIssue } from '../../git/providers/types';
import type { ProjectRepositoryWithToken } from '../../projects/Project';
import type { AllowedAuthor } from './allowedAuthors';
import { approvalNeed } from './approvalNeed';

const repository = { id: 1, provider: 'gitlab', url: 'https://gitlab.example.test/g/r', owner: 'g', repoName: 'r' } as ProjectRepositoryWithToken;
const person: AllowedAuthor = { provider: 'gitlab', host: 'gitlab.example.test', userId: 7, kind: 'user', login: 'friend' };
const issue: RemoteIssue = {
  number: 1, title: 'T', body: 'one\r\ntwo', state: 'open', labels: [], user: { login: 'friend', avatarUrl: '', id: 7 },
  viaApp: false, fromElsewhere: false, isPullRequest: false, createdAt: '', updatedAt: '', htmlUrl: '',
};
const clean: IssueProvenance = { title: 'T', body: 'one\ntwo', authorId: 7, authorKind: 'user', verdict: 'clean' };

async function judge(
  more: { issue?: Partial<RemoteIssue>; allowed?: AllowedAuthor[]; record?: Partial<IssueProvenance> | Error } = {},
) {
  const getIssueProvenance = vi.fn(async () => {
    if (more.record instanceof Error) throw more.record;
    return { ...clean, ...more.record };
  });
  const need = await approvalNeed(
    { ...issue, ...more.issue }, repository, more.allowed ?? [person], { reader: { getIssueProvenance }, warn: () => undefined },
  );
  return { need, read: getIssueProvenance.mock.calls.length };
}

describe('approvalNeed', () => {
  it('asks nobody for an allowed author whose record is clean, whatever the line ends', async () => {
    expect((await judge()).need).toEqual({ required: false, authorId: 7 });
  });

  it.each<[string, Parameters<typeof judge>[0]]>([
    ['no author is allowed', { allowed: [] }],
    ['the number is another, whatever the name', { issue: { user: { login: 'friend', avatarUrl: '', id: 8 } } }],
    ['the number is not said', { issue: { user: { login: 'friend', avatarUrl: '', id: null } } }],
    ['the host is another GitLab', { allowed: [{ ...person, host: 'gitlab.other.test' }] }],
    ['the service is another', { allowed: [{ ...person, provider: 'github' }] }],
  ])('asks, and reads no record, when %s', async (_name, more) => {
    expect(await judge(more)).toEqual({ need: { required: true, why: null, retryAfterMs: null }, read: 0 });
  });

  it.each<[string, Parameters<typeof judge>[0], string]>([
    ['it was written through an app and a person is allowed', { issue: { viaApp: true } }, 'written_by_app'],
    ['it was brought in', { issue: { fromElsewhere: true } }, 'imported'],
    ['another edited it', { record: { verdict: 'edited_by_other' } }, 'edited_by_other'],
    ['it was moved', { record: { verdict: 'moved' } }, 'moved'],
    ['the record cannot tell', { record: { verdict: 'unknown' } }, 'history_unknown'],
    ['the record names another author', { record: { authorId: 8 } }, 'history_unknown'],
    ['the record says it is a bot', { record: { authorKind: 'bot' } }, 'history_unknown'],
    ['the record holds other words', { record: { body: 'one\ntwo\nthree' } }, 'text_differs'],
    ['the record cannot be read', { record: new TypeError('fetch failed') }, 'history_unreadable'],
  ])('asks when %s', async (_name, more, why) => {
    expect((await judge(more)).need).toMatchObject({ required: true, why });
  });

  it('takes a bot that is allowed, also through its app', async () => {
    const bot = { ...person, kind: 'bot' as const };
    expect((await judge({ allowed: [bot], issue: { viaApp: true }, record: { authorKind: 'bot' } })).need.required).toBe(false);
  });

  it('passes on how long the provider asks to be left alone', async () => {
    const { need } = await judge({ record: new GitProviderHttpError('refused', 429, 5000) });
    expect(need).toMatchObject({ why: 'history_unreadable', retryAfterMs: 5000 });
  });
});
