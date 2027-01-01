// What the check of a push step asks the real clients for: the head of a branch, the default branch, and a stop.
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { GitHubClient } from './GitHubClient';
import { GitLabClient } from './GitLabClient';
import type { IGitProviderClient, RepoRef } from './types';

const fetched = vi.fn<typeof fetch>();
const answer = (status: number, body: unknown): Response => new Response(JSON.stringify(body), { status });

beforeEach(() => {
  fetched.mockReset();
  vi.stubGlobal('fetch', fetched);
});
afterEach(() => vi.unstubAllGlobals());

const clients: Array<[RepoRef['provider'], () => IGitProviderClient, object]> = [
  ['github', () => new GitHubClient(), { commit: { sha: 'abc' } }],
  ['gitlab', () => new GitLabClient(), { commit: { id: 'abc' } }],
];

describe.each(clients)('%s', (provider, make, branch) => {
  const ref: RepoRef = { provider, owner: 'o', repoName: 'r', url: null as unknown as string, token: 'key' };

  it('answers no head only for a 404, whatever the body of another refusal says', async () => {
    fetched.mockResolvedValueOnce(answer(200, branch));
    expect(await make().getBranchHeadSha(ref, 'topic')).toBe('abc');
    fetched.mockResolvedValueOnce(answer(404, { message: 'Not Found' }));
    expect(await make().getBranchHeadSha(ref, 'topic')).toBeNull();
    fetched.mockResolvedValueOnce(answer(403, { message: 'see error 404 in the docs' }));
    await expect(make().getBranchHeadSha(ref, 'topic')).rejects.toMatchObject({ status: 403 });
  });

  it('reads the default branch, and rejects for a repository that cannot be read', async () => {
    fetched.mockResolvedValueOnce(answer(200, { default_branch: 'trunk' }));
    expect(await make().getDefaultBranch(ref)).toBe('trunk');
    fetched.mockResolvedValueOnce(answer(404, {}));
    await expect(make().getDefaultBranch(ref)).rejects.toMatchObject({ status: 404 });
  });

  it('writes the body of a pull request over, and nothing else of it', async () => {
    fetched.mockResolvedValueOnce(answer(200, {}));
    await make().updatePullRequestBody(ref, 7, 'new body');
    const [url, init] = fetched.mock.calls[0];
    expect(String(url)).toContain(provider === 'github' ? '/repos/o/r/pulls/7' : '/projects/o%2Fr/merge_requests/7');
    expect([init?.method, JSON.parse(String(init?.body))]).toEqual(
      provider === 'github' ? ['PATCH', { body: 'new body' }] : ['PUT', { description: 'new body' }],
    );
  });

  it('hands the signal of a stop to every request of a check, the creation included', async () => {
    const { signal } = new AbortController();
    fetched.mockImplementation(async () => answer(500, {}));
    const client = make();
    await Promise.allSettled([
      client.getBranchHeadSha(ref, 'topic', { signal }),
      client.getDefaultBranch(ref, { signal }),
      client.findPullRequestByBranch(ref, 'topic', { signal }),
      client.createPullRequest(ref, { head: 'topic', base: 'main', title: 't' }, { signal }),
    ]);
    expect(fetched.mock.calls.map(([, init]) => init?.signal)).toEqual([signal, signal, signal, signal]);
    expect(fetched.mock.calls.at(-1)![1]?.method).toBe('POST');
  });
});
