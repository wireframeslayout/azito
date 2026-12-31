import { afterEach, describe, expect, it, vi } from 'vitest';
import { GitHubClient } from './GitHubClient';
import { GitLabClient } from './GitLabClient';
import type { IGitProviderClient, RepoRef } from './types';

const answer = (body: unknown) => new Response(JSON.stringify(body), { status: 200 });
const fetched = vi.fn<typeof fetch>();
vi.stubGlobal('fetch', fetched);
afterEach(() => fetched.mockReset());

const clients: [string, () => IGitProviderClient, RepoRef, Record<string, unknown>][] = [
  ['GitHub', () => new GitHubClient(), { provider: 'github', owner: 'o', repoName: 'r', url: null, token: 't' },
    { number: 1, title: 'x', state: 'open', labels: [{ name: 'ready' }], user: { login: 'someone' } }],
  ['GitLab', () => new GitLabClient(), { provider: 'gitlab', owner: 'o', repoName: 'r', url: 'https://gitlab.example.test/o/r', token: 't' },
    { iid: 1, title: 'x', state: 'opened', labels: ['ready'], author: { username: 'someone' } }],
];

describe.each(clients)('%s', (_name, make, ref, raw) => {
  it('reads an issue past what it has kept when asked to, and only then', async () => {
    const client = make();
    fetched.mockImplementation(async () => answer(raw));
    await client.getIssue(ref, 1);
    fetched.mockImplementation(async () => answer({ ...raw, title: 'changed' }));
    expect((await client.getIssue(ref, 1)).title).toBe('x');
    expect(await client.getIssue(ref, 1, { fresh: true })).toMatchObject({
      title: 'changed', state: 'open', labels: [{ name: 'ready' }], user: { login: 'someone' },
    });
    expect(fetched).toHaveBeenCalledTimes(2);
  });

  it('rejects when the visibility of a repository cannot be read', async () => {
    fetched.mockImplementation(async () => new Response('', { status: 404 }));
    await expect(make().isPublicRepository(ref)).rejects.toThrow(/404/);
  });
});

describe('isPublicRepository', () => {
  it.each([
    [{ private: false, visibility: 'public' }, true], [{ private: true, visibility: 'private' }, false],
    [{ private: true, visibility: 'internal' }, true], [{}, true],
  ])('GitHub %o: %s', async (body, expected) => {
    fetched.mockResolvedValue(answer(body));
    expect(await new GitHubClient().isPublicRepository(clients[0][2])).toBe(expected);
  });

  it.each([[{ visibility: 'public' }, true], [{ visibility: 'internal' }, true], [{ visibility: 'private' }, false], [{}, true]])(
    'GitLab %o: %s', async (body, expected) => {
      fetched.mockResolvedValue(answer(body));
      expect(await new GitLabClient().isPublicRepository(clients[1][2])).toBe(expected);
    },
  );
});
