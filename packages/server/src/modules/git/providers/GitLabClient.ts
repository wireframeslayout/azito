import { getCliTokenSync } from './cliToken';
import type {
  RemoteIssue, ListIssuesOptions, ListIssuesResult, GetIssueOptions,
  RemotePullRequest, ListPullRequestsOptions, ListPullRequestsResult,
  IGitProviderClient, RepoRef, CreatePullRequestParams,
  RemoteRepositorySummary, ListAccessibleRepositoriesResult, WatchReadOptions, RemoteUser, IssueProvenance,
  RequestOptions,
} from './types';
import { readGitLabProvenance } from './gitlabProvenance';
import { GitProviderHttpError } from './types';
import { retryAfterMs, watchInit } from './watchRead';

interface CacheEntry<T> {
  data: T;
  expiresAt: number;
}

const CACHE_TTL = 5 * 60 * 1000;
const LIST_CACHE_TTL = 60 * 1000;
/** listAccessibleRepositoriesの1ページあたりの件数。 */
const REPOS_PER_PAGE = 50;
/** listAccessibleRepositoriesの最大ページ数（無制限ページングを防ぐ上限）。 */
const REPOS_MAX_PAGES = 2;

export class GitLabClient implements IGitProviderClient {
  private cache = new Map<string, CacheEntry<unknown>>();

  /**
   * Per-host `glab` CLI token fallback (stage 2 of the two-stage resolution
   * in `docs/ja/github-integration.md`). Delegates to the shared, TTL'd
   * `cliToken` module — the same credentials hub代行 code distribution uses.
   */
  private getGlabToken(host: string): string | null {
    return getCliTokenSync({ provider: 'gitlab', host });
  }

  private resolveToken(repoToken: string | null, host: string): string | null {
    return repoToken || this.getGlabToken(host);
  }

  private getBaseUrl(repoUrl: string | null): string {
    if (!repoUrl) return 'https://gitlab.com';
    try {
      const url = new URL(repoUrl);
      return `${url.protocol}//${url.host}`;
    } catch {
      return 'https://gitlab.com';
    }
  }

  hasCredential(ref: RepoRef): boolean {
    return this.resolveToken(ref.token, new URL(this.getBaseUrl(ref.url)).host) !== null;
  }

  private getCached<T>(key: string): T | null {
    const entry = this.cache.get(key);
    if (!entry) return null;
    if (Date.now() > entry.expiresAt) {
      this.cache.delete(key);
      return null;
    }
    return entry.data as T;
  }

  private setCache<T>(key: string, data: T, ttl: number = CACHE_TTL): void {
    this.cache.set(key, { data, expiresAt: Date.now() + ttl });
  }

  /** Invalidates cached merge-request listings/lookups for a project after a mutation (createPullRequest). */
  private invalidateMrCache(baseUrl: string, owner: string, repo: string): void {
    for (const key of this.cache.keys()) {
      if (key.startsWith(`gl:mrs:${baseUrl}:${owner}/${repo}`) || key.startsWith(`gl:mr:${baseUrl}:${owner}/${repo}`)) {
        this.cache.delete(key);
      }
    }
  }

  /** Invalidates all cached issue listing pages for a repo (used when opts.fresh, so a later Load more never reads a stale page). */
  private invalidateIssueListCache(baseUrl: string, owner: string, repo: string): void {
    const prefix = `gl:list:${baseUrl}:${owner}/${repo}`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  /** Invalidates all cached merge-request listing pages for a project (used when opts.fresh, so a later Load more never reads a stale page). */
  private invalidateMrListCache(baseUrl: string, owner: string, repo: string): void {
    const prefix = `gl:mrs:${baseUrl}:${owner}/${repo}`;
    for (const key of this.cache.keys()) {
      if (key.startsWith(prefix)) this.cache.delete(key);
    }
  }

  private async request<T>(baseUrl: string, path: string, token: string | null, init?: RequestInit): Promise<T> {
    const headers: Record<string, string> = { 'Content-Type': 'application/json' };
    if (token) headers['PRIVATE-TOKEN'] = token;

    const res = await fetch(`${baseUrl}/api/v4${path}`, { ...init, headers });
    if (!res.ok) {
      const body = await res.text().catch(() => '');
      throw new GitProviderHttpError(`GitLab API ${res.status}: ${body}`, res.status, retryAfterMs(res.headers, 'ratelimit'));
    }
    return res.json() as Promise<T>;
  }

  private toRemoteIssue(raw: any, baseUrl: string, owner: string, repo: string): RemoteIssue {
    return {
      number: raw.iid,
      title: raw.title,
      body: raw.description ?? null,
      state: raw.state === 'opened' ? 'open' : raw.state,
      labels: (raw.labels || []).map((l: string) => ({ name: l, color: '' })),
      user: {
        login: raw.author?.username || '',
        avatarUrl: raw.author?.avatar_url || '',
        id: typeof raw.author?.id === 'number' ? raw.author.id : null,
      },
      viaApp: false,
      fromElsewhere: raw.imported !== false || raw.service_desk_reply_to !== null,
      isPullRequest: false,
      createdAt: raw.created_at,
      updatedAt: raw.updated_at,
      htmlUrl: raw.web_url || `${baseUrl}/${owner}/${repo}/-/issues/${raw.iid}`,
    };
  }

  private mapState(state: string): string {
    if (state === 'open') return 'opened';
    if (state === 'closed') return 'closed';
    return 'all';
  }

  async listIssues(ref: RepoRef, opts: ListIssuesOptions = {}): Promise<ListIssuesResult> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const state = opts.state || 'open';
    const page = opts.page || 1;
    const perPage = opts.perPage || 20;

    const projectPath = encodeURIComponent(`${owner}/${repo}`);
    const params = new URLSearchParams({
      page: String(page), per_page: String(perPage),
      order_by: opts.oldestFirst ? 'created_at' : 'updated_at', sort: opts.oldestFirst ? 'asc' : 'desc',
    });
    if (state !== 'all') params.set('state', this.mapState(state));
    if (opts.labels) params.set('labels', opts.labels);

    const cacheKey = `gl:list:${baseUrl}:${owner}/${repo}?${params.toString()}`;
    if (opts.fresh) {
      this.invalidateIssueListCache(baseUrl, owner, repo);
    } else {
      const cached = this.getCached<ListIssuesResult>(cacheKey);
      if (cached) return cached;
    }

    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(ref.token, host);
    const raw = await this.request<any[]>(baseUrl, `/projects/${projectPath}/issues?${params.toString()}`, resolvedToken, watchInit(opts));
    const issues = raw.map((i) => this.toRemoteIssue(i, baseUrl, owner, repo));
    const result: ListIssuesResult = { issues, page, hasMore: issues.length === perPage };

    this.setCache(cacheKey, result, LIST_CACHE_TTL);
    return result;
  }

  async searchIssues(ref: RepoRef, query: string): Promise<RemoteIssue[]> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${owner}/${repo}`);

    const cacheKey = `gl:search:${baseUrl}:${owner}/${repo}:${query}`;
    const cached = this.getCached<RemoteIssue[]>(cacheKey);
    if (cached) return cached;

    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(ref.token, host);
    const params = new URLSearchParams({ search: query, per_page: '30', order_by: 'updated_at', sort: 'desc' });
    const raw = await this.request<any[]>(baseUrl, `/projects/${projectPath}/issues?${params.toString()}`, resolvedToken);
    const issues = raw.map((i) => this.toRemoteIssue(i, baseUrl, owner, repo));

    this.setCache(cacheKey, issues);
    return issues;
  }

  async getIssue(ref: RepoRef, issueNumber: number, opts: GetIssueOptions = {}): Promise<RemoteIssue> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${owner}/${repo}`);

    const cacheKey = `gl:issue:${baseUrl}:${owner}/${repo}#${issueNumber}`;
    const cached = opts.fresh ? null : this.getCached<RemoteIssue>(cacheKey);
    if (cached) return cached;

    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(ref.token, host);
    const raw = await this.request<any>(baseUrl, `/projects/${projectPath}/issues/${issueNumber}`, resolvedToken, watchInit(opts));
    const issue = this.toRemoteIssue(raw, baseUrl, owner, repo);

    this.setCache(cacheKey, issue);
    return issue;
  }

  async getUserByLogin(ref: RepoRef, login: string, opts: WatchReadOptions = {}): Promise<RemoteUser | null> {
    const baseUrl = this.getBaseUrl(ref.url);
    const token = this.resolveToken(ref.token, new URL(baseUrl).host);
    const found = await this.request<any[]>(baseUrl, `/users?${new URLSearchParams({ username: login })}`, token, watchInit(opts));
    const id: unknown = found[0]?.id;
    if (typeof id !== 'number') return null;
    // The list does not say whether it is a bot.
    const raw = await this.request<any>(baseUrl, `/users/${id}`, token, watchInit(opts));
    return typeof raw.bot === 'boolean' && typeof raw.username === 'string'
      ? { id, login: raw.username, kind: raw.bot ? 'bot' : 'user' }
      : null;
  }

  async getIssueProvenance(ref: RepoRef, issueNumber: number, opts: WatchReadOptions = {}): Promise<IssueProvenance> {
    const baseUrl = this.getBaseUrl(ref.url);
    return readGitLabProvenance(`${baseUrl}/api/graphql`, this.resolveToken(ref.token, new URL(baseUrl).host), ref, issueNumber, opts);
  }

  async isPublicRepository(ref: RepoRef, opts: WatchReadOptions = {}): Promise<boolean> {
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${ref.owner}/${ref.repoName}`);
    const token = this.resolveToken(ref.token, new URL(baseUrl).host);
    const raw = await this.request<any>(baseUrl, `/projects/${projectPath}`, token, watchInit(opts));
    // `internal` lets every signed-in user write an issue, and no visibility at all is not known to be private.
    return raw.visibility !== 'private';
  }

  private toRemotePullRequest(raw: any, baseUrl: string, owner: string, repo: string): RemotePullRequest {
    let state: 'open' | 'closed' | 'merged' = 'open';
    if (raw.state === 'merged') state = 'merged';
    else if (raw.state === 'closed') state = 'closed';
    else if (raw.state === 'opened') state = 'open';

    return {
      number: raw.iid,
      title: raw.title,
      body: raw.description ?? null,
      state,
      user: {
        login: raw.author?.username || '',
        avatarUrl: raw.author?.avatar_url || null,
      },
      labels: (raw.labels || []).map((l: string) => ({ name: l, color: '' })),
      htmlUrl: raw.web_url || `${baseUrl}/${owner}/${repo}/-/merge_requests/${raw.iid}`,
      headBranch: raw.source_branch || '',
      fromFork: raw.source_project_id && raw.target_project_id ? raw.source_project_id !== raw.target_project_id : null,
      baseBranch: raw.target_branch || '',
      draft: raw.draft || raw.work_in_progress || false,
      createdAt: raw.created_at,
      updatedAt: raw.updated_at,
    };
  }

  private mapMrState(state: string): string {
    if (state === 'open') return 'opened';
    if (state === 'closed') return 'closed';
    if (state === 'merged') return 'merged';
    return 'all';
  }

  async listPullRequests(ref: RepoRef, opts: ListPullRequestsOptions = {}): Promise<ListPullRequestsResult> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const state = opts.state || 'open';
    const page = opts.page || 1;
    const perPage = opts.perPage || 20;

    const projectPath = encodeURIComponent(`${owner}/${repo}`);
    const params = new URLSearchParams({
      page: String(page),
      per_page: String(perPage),
      order_by: 'updated_at',
      sort: 'desc',
    });
    if (state !== 'all') params.set('state', this.mapMrState(state));

    const cacheKey = `gl:mrs:${baseUrl}:${owner}/${repo}?${params.toString()}`;
    if (opts.fresh) {
      this.invalidateMrListCache(baseUrl, owner, repo);
    } else {
      const cached = this.getCached<ListPullRequestsResult>(cacheKey);
      if (cached) return cached;
    }

    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(ref.token, host);
    const raw = await this.request<any[]>(baseUrl, `/projects/${projectPath}/merge_requests?${params.toString()}`, resolvedToken);
    const pullRequests = raw.map((mr) => this.toRemotePullRequest(mr, baseUrl, owner, repo));
    const result: ListPullRequestsResult = { pullRequests, page, hasMore: pullRequests.length === perPage };

    this.setCache(cacheKey, result, LIST_CACHE_TTL);
    return result;
  }

  async getPullRequest(ref: RepoRef, prNumber: number): Promise<RemotePullRequest> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${owner}/${repo}`);

    const cacheKey = `gl:mr:${baseUrl}:${owner}/${repo}!${prNumber}`;
    const cached = this.getCached<RemotePullRequest>(cacheKey);
    if (cached) return cached;

    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(ref.token, host);
    const raw = await this.request<any>(baseUrl, `/projects/${projectPath}/merge_requests/${prNumber}`, resolvedToken);
    const pr = this.toRemotePullRequest(raw, baseUrl, owner, repo);

    this.setCache(cacheKey, pr);
    return pr;
  }

  // findPullRequestByBranch is not cached: it backs push-completion verification,
  // which must observe the MR the instant it lands.
  async findPullRequestByBranch(ref: RepoRef, branch: string, opts?: RequestOptions): Promise<RemotePullRequest | null> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${owner}/${repo}`);
    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(ref.token, host);

    const params = new URLSearchParams({ state: 'opened', source_branch: branch, per_page: '1' });
    const raw = await this.request<any[]>(baseUrl, `/projects/${projectPath}/merge_requests?${params.toString()}`, resolvedToken, opts);
    return raw[0] ? this.toRemotePullRequest(raw[0], baseUrl, owner, repo) : null;
  }

  async getDefaultBranch(ref: RepoRef, opts?: RequestOptions): Promise<string> {
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${ref.owner}/${ref.repoName}`);
    const resolvedToken = this.resolveToken(ref.token, new URL(baseUrl).host);
    const raw = await this.request<any>(baseUrl, `/projects/${projectPath}`, resolvedToken, opts);
    return raw.default_branch;
  }

  async getBranchHeadSha(ref: RepoRef, branch: string, opts?: RequestOptions): Promise<string | null> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${owner}/${repo}`);
    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(ref.token, host);
    try {
      const raw = await this.request<any>(baseUrl, `/projects/${projectPath}/repository/branches/${encodeURIComponent(branch)}`, resolvedToken, opts);
      return raw?.commit?.id ?? null;
    } catch (err) {
      if (err instanceof GitProviderHttpError && err.status === 404) return null;
      throw err;
    }
  }

  async createPullRequest(ref: RepoRef, params: CreatePullRequestParams, opts?: RequestOptions): Promise<RemotePullRequest> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${owner}/${repo}`);
    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(ref.token, host);

    const target = params.base || await this.getDefaultBranch(ref, opts);
    const raw = await this.request<any>(baseUrl, `/projects/${projectPath}/merge_requests`, resolvedToken, {
      ...opts,
      method: 'POST',
      body: JSON.stringify({
        source_branch: params.head,
        target_branch: target,
        title: params.title,
        description: params.body,
      }),
    });

    this.invalidateMrCache(baseUrl, owner, repo);
    return this.toRemotePullRequest(raw, baseUrl, owner, repo);
  }

  async updatePullRequestBody(ref: RepoRef, number: number, body: string, opts?: RequestOptions): Promise<void> {
    const { owner, repoName: repo } = ref;
    const baseUrl = this.getBaseUrl(ref.url);
    const projectPath = encodeURIComponent(`${owner}/${repo}`);
    await this.request<unknown>(baseUrl, `/projects/${projectPath}/merge_requests/${number}`, this.resolveToken(ref.token, new URL(baseUrl).host), {
      ...opts,
      method: 'PUT',
      body: JSON.stringify({ description: body }),
    });
    this.invalidateMrCache(baseUrl, owner, repo);
  }

  private toRemoteRepositorySummary(raw: any): RemoteRepositorySummary {
    const pathWithNamespace: string = raw.path_with_namespace || raw.name || '';
    const segments = pathWithNamespace.split('/').filter((s: string) => s.length > 0);
    const repoName = segments.pop() || raw.name || '';
    const owner = segments.join('/');
    return {
      provider: 'gitlab',
      owner,
      repoName,
      httpsUrl: raw.http_url_to_repo || raw.web_url,
      defaultBranch: raw.default_branch || 'main',
      private: raw.visibility ? raw.visibility !== 'public' : true,
      updatedAt: raw.last_activity_at || raw.updated_at,
    };
  }

  async listAccessibleRepositories(token: string | null): Promise<ListAccessibleRepositoriesResult> {
    const baseUrl = this.getBaseUrl(null);
    const host = new URL(baseUrl).host;
    const resolvedToken = this.resolveToken(token, host);

    const repositories: RemoteRepositorySummary[] = [];
    let truncated = false;
    for (let page = 1; page <= REPOS_MAX_PAGES; page++) {
      const params = new URLSearchParams({
        membership: 'true',
        order_by: 'last_activity_at',
        per_page: String(REPOS_PER_PAGE),
        page: String(page),
      });
      const raw = await this.request<any[]>(baseUrl, `/projects?${params.toString()}`, resolvedToken);
      repositories.push(...raw.map((r) => this.toRemoteRepositorySummary(r)));
      if (raw.length < REPOS_PER_PAGE) break;
      if (page === REPOS_MAX_PAGES) truncated = true;
    }

    return { repositories, truncated };
  }
}
