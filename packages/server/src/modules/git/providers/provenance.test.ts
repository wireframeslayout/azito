import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubClient } from './GitHubClient';
import { GitLabClient } from './GitLabClient';
import { GitProviderHttpError, type IssueProvenance, type RepoRef } from './types';

vi.mock('child_process', () => ({ execFileSync: vi.fn(() => { throw new Error('no CLI'); }) }));

const github: RepoRef = { provider: 'github', owner: 'o', repoName: 'r', url: 'https://github.com/o/r', token: 'ghp_secret' };
const gitlab: RepoRef = { provider: 'gitlab', owner: 'g/sub', repoName: 'r', url: 'https://gitlab.example.test/g/sub/r', token: 'glpat_secret' };

function answers(body: unknown, init: ResponseInit = {}) {
  const fetched = vi.fn(async () => new Response(JSON.stringify(body), init));
  vi.stubGlobal('fetch', fetched);
  return fetched;
}

afterEach(() => vi.unstubAllGlobals());

const AUTHOR = { __typename: 'User', databaseId: 7 };
const OTHER = { __typename: 'User', databaseId: 8 };
const page = (nodes: unknown[], hasNextPage = false) => ({ pageInfo: { hasNextPage }, nodes });
const githubIssue = (more: Record<string, unknown> = {}) => ({
  data: {
    repository: {
      issue: {
        title: 'T', body: 'b', lastEditedAt: null, author: AUTHOR, userContentEdits: page([]), timelineItems: page([]), ...more,
      },
    },
  },
});
const edited = (editors: unknown[], more: Record<string, unknown> = {}) => githubIssue({
  lastEditedAt: '2026-01-01T00:00:00Z', userContentEdits: page(editors.map((editor) => ({ editor })), false), ...more,
});

describe('GitHub: who wrote an issue', () => {
  const read = async (body: unknown): Promise<IssueProvenance> => {
    answers(body);
    return new GitHubClient().getIssueProvenance(github, 1);
  };

  it.each<[string, unknown, IssueProvenance['verdict']]>([
    ['never edited', githubIssue(), 'clean'],
    ['edited by the author alone', edited([AUTHOR, AUTHOR]), 'clean'],
    ['its body edited by another', edited([AUTHOR, OTHER]), 'edited_by_other'],
    ['its title renamed by another', githubIssue({ timelineItems: page([{ __typename: 'RenamedTitleEvent', actor: OTHER }]) }), 'edited_by_other'],
    ['renamed by the author', githubIssue({ timelineItems: page([{ __typename: 'RenamedTitleEvent', actor: AUTHOR }]) }), 'clean'],
    ['moved here', githubIssue({ timelineItems: page([{ __typename: 'TransferredEvent' }]) }), 'moved'],
    ['made of a draft', githubIssue({ timelineItems: page([{ __typename: 'ConvertedFromDraftEvent' }]) }), 'moved'],
    ['edited by nobody known', edited([null]), 'unknown'],
    ['said to be edited with no record', githubIssue({ lastEditedAt: '2026-01-01T00:00:00Z' }), 'unknown'],
    ['with more edits than were answered', githubIssue({ userContentEdits: page([], true) }), 'unknown'],
    ['with more events than were answered', githubIssue({ timelineItems: page([], true) }), 'unknown'],
    ['written by nobody known', githubIssue({ author: null }), 'unknown'],
  ])('an issue %s', async (_name, body, verdict) => {
    expect((await read(body)).verdict).toBe(verdict);
  });

  it('asks the instance where it is, with the words and the author in the same answer', async () => {
    const fetched = answers(githubIssue());
    const found = await new GitHubClient().getIssueProvenance({ ...github, url: 'https://ghe.example.test/o/r' }, 1);
    expect(found).toEqual({ title: 'T', body: 'b', authorId: 7, authorKind: 'user', verdict: 'clean' });
    expect(fetched.mock.calls[0]).toMatchObject(['https://ghe.example.test/api/graphql', { method: 'POST' }]);
  });

  it.each<[string, unknown, ResponseInit]>([
    ['a refusal', { message: 'ghp_secret' }, { status: 403 }],
    ['errors beside the data', { ...githubIssue(), errors: [{ message: 'ghp_secret' }] }, {}],
    ['no issue', { data: { repository: { issue: null } } }, {}],
  ])('rejects on %s, without the key in the message', async (_name, body, init) => {
    answers(body, init);
    const failed = await new GitHubClient().getIssueProvenance(github, 1).catch((err: Error) => err);
    expect(failed).toBeInstanceOf(Error);
    expect((failed as Error).message).not.toContain('ghp_secret');
  });

  it('says how long it is asked to wait', async () => {
    answers({}, { status: 429, headers: { 'retry-after': '60' } });
    const failed = await new GitHubClient().getIssueProvenance(github, 1).catch((err: unknown) => err);
    expect(failed).toBeInstanceOf(GitProviderHttpError);
    expect((failed as GitProviderHttpError).retryAfterMs).toBe(60_000);
  });

  it('rejects without a key and asks nothing', async () => {
    const fetched = answers(githubIssue());
    await expect(new GitHubClient().getIssueProvenance({ ...github, token: null }, 1)).rejects.toThrow('No key');
    expect(fetched).not.toHaveBeenCalled();
  });

  it('finds a user by name, but no organization', async () => {
    answers({ id: 7, login: 'Someone', type: 'User' });
    expect(await new GitHubClient().getUserByLogin(github, 'someone')).toEqual({ id: 7, login: 'Someone', kind: 'user' });
    answers({ id: 9, login: 'org', type: 'Organization' });
    expect(await new GitHubClient().getUserByLogin(github, 'org')).toBeNull();
    answers({}, { status: 404 });
    expect(await new GitHubClient().getUserByLogin(github, 'nobody')).toBeNull();
  });

  it('takes an issue as written through an app where that is not said', async () => {
    const raw = { number: 1, title: 'T', state: 'open', labels: [], user: { login: 'a', id: 7 } };
    answers(raw);
    expect(await new GitHubClient().getIssue(github, 1, { fresh: true })).toMatchObject({ viaApp: true, user: { id: 7 } });
    answers({ ...raw, performed_via_github_app: null });
    expect(await new GitHubClient().getIssue(github, 1, { fresh: true })).toMatchObject({ viaApp: false, isPullRequest: false });
  });
});

const note = (action: string | null) => ({ systemNoteMetadata: action === null ? null : { action } });
const gitlabIssue = (more: Record<string, unknown> = {}) => ({
  data: {
    project: {
      issue: {
        title: 'T', description: 'b', lockVersion: 0, author: { id: 'gid://gitlab/User/7', bot: false }, notes: page([note('label')]), ...more,
      },
    },
  },
});

describe('GitLab: who wrote an issue', () => {
  it.each<[string, unknown, IssueProvenance['verdict']]>([
    ['never written again', gitlabIssue(), 'clean'],
    ['written again, by whoever it was', gitlabIssue({ lockVersion: 1 }), 'edited_by_other'],
    ['moved here', gitlabIssue({ notes: page([note('moved')]) }), 'moved'],
    ['cloned here', gitlabIssue({ notes: page([note('cloned')]) }), 'moved'],
    ['with a note of a kind that is not known', gitlabIssue({ notes: page([note('something_new')]) }), 'unknown'],
    ['with a note that does not say its kind', gitlabIssue({ notes: page([note(null)]) }), 'unknown'],
    ['with more notes than were answered', gitlabIssue({ notes: page([], true) }), 'unknown'],
    ['with no count of writes', gitlabIssue({ lockVersion: null }), 'unknown'],
  ])('an issue %s', async (_name, body, verdict) => {
    answers(body);
    expect((await new GitLabClient().getIssueProvenance(gitlab, 1)).verdict).toBe(verdict);
  });

  it('answers the author and whether it is a bot', async () => {
    const fetched = answers(gitlabIssue({ author: { id: 'gid://gitlab/User/9', bot: true } }));
    expect(await new GitLabClient().getIssueProvenance(gitlab, 1)).toMatchObject({ authorId: 9, authorKind: 'bot' });
    expect(fetched.mock.calls[0]).toMatchObject(['https://gitlab.example.test/api/graphql', { method: 'POST' }]);
  });

  it('rejects on errors, without the key in the message', async () => {
    answers({ errors: [{ message: 'glpat_secret' }] });
    const failed = await new GitLabClient().getIssueProvenance(gitlab, 1).catch((err: Error) => err) as Error;
    expect(failed.message).not.toContain('glpat_secret');
  });

  it('takes an issue as brought in unless it is said not to be', async () => {
    const raw = { iid: 1, title: 'T', state: 'opened', labels: [], author: { username: 'a', id: 7 } };
    answers(raw);
    expect(await new GitLabClient().getIssue(gitlab, 1, { fresh: true })).toMatchObject({ fromElsewhere: true });
    answers({ ...raw, imported: false, service_desk_reply_to: null });
    expect(await new GitLabClient().getIssue(gitlab, 1, { fresh: true })).toMatchObject({ fromElsewhere: false });
    answers({ ...raw, imported: false, service_desk_reply_to: 'x@example.test' });
    expect(await new GitLabClient().getIssue(gitlab, 1, { fresh: true })).toMatchObject({ fromElsewhere: true });
  });
});
