import type {
  IGitProviderClient, GetIssueOptions, ListIssuesOptions, ListIssuesResult, RemoteIssue,
  ListPullRequestsOptions, ListPullRequestsResult, RemotePullRequest,
  RepoRef, CreatePullRequestParams, ListAccessibleRepositoriesResult, WatchReadOptions, RemoteUser, IssueProvenance,
  RequestOptions,
} from './types';
import type { ProjectRepositoryWithToken as ProjectRepository } from '../../projects/Project';
import { GitHubClient } from './GitHubClient';
import { GitLabClient } from './GitLabClient';

export class GitProviderService {
  private github = new GitHubClient();
  private gitlab = new GitLabClient();

  private getClient(provider: RepoRef['provider']): IGitProviderClient {
    if (provider === 'gitlab') return this.gitlab;
    return this.github;
  }

  /**
   * Builds the provider-agnostic RepoRef from a ProjectRepository. Owner/repoName
   * presence is validated once here instead of scattered across every call site.
   */
  toRepoRef(repo: ProjectRepository): RepoRef {
    if (!repo.owner || !repo.repoName) throw new Error('Repository owner and name required');
    return {
      provider: repo.provider === 'gitlab' ? 'gitlab' : 'github',
      owner: repo.owner,
      repoName: repo.repoName,
      url: repo.url,
      token: repo.token,
    };
  }

  /** Whether there is a key to ask the repository with (its own, or the one of the provider's CLI on this machine). */
  hasCredential(repo: ProjectRepository): boolean {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).hasCredential(ref);
  }

  async listIssues(repo: ProjectRepository, opts?: ListIssuesOptions): Promise<ListIssuesResult> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).listIssues(ref, opts);
  }

  async searchIssues(repo: ProjectRepository, query: string): Promise<RemoteIssue[]> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).searchIssues(ref, query);
  }

  async getIssue(repo: ProjectRepository, issueNumber: number, opts?: GetIssueOptions): Promise<RemoteIssue> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).getIssue(ref, issueNumber, opts);
  }

  async getUserByLogin(repo: ProjectRepository, login: string, opts?: WatchReadOptions): Promise<RemoteUser | null> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).getUserByLogin(ref, login, opts);
  }

  async getIssueProvenance(repo: ProjectRepository, issueNumber: number, opts?: WatchReadOptions): Promise<IssueProvenance> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).getIssueProvenance(ref, issueNumber, opts);
  }

  async isPublicRepository(repo: ProjectRepository, opts?: WatchReadOptions): Promise<boolean> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).isPublicRepository(ref, opts);
  }

  async listPullRequests(repo: ProjectRepository, opts?: ListPullRequestsOptions): Promise<ListPullRequestsResult> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).listPullRequests(ref, opts);
  }

  async getPullRequest(repo: ProjectRepository, prNumber: number): Promise<RemotePullRequest> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).getPullRequest(ref, prNumber);
  }

  async findPullRequestByBranch(repo: ProjectRepository, branch: string, opts?: RequestOptions): Promise<RemotePullRequest | null> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).findPullRequestByBranch(ref, branch, opts);
  }

  async getDefaultBranch(repo: ProjectRepository, opts?: RequestOptions): Promise<string> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).getDefaultBranch(ref, opts);
  }

  async createPullRequest(repo: ProjectRepository, params: CreatePullRequestParams, opts?: RequestOptions): Promise<RemotePullRequest> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).createPullRequest(ref, params, opts);
  }

  async updatePullRequestBody(repo: ProjectRepository, number: number, body: string, opts?: RequestOptions): Promise<void> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).updatePullRequestBody(ref, number, body, opts);
  }

  async getBranchHeadSha(repo: ProjectRepository, branch: string, opts?: RequestOptions): Promise<string | null> {
    const ref = this.toRepoRef(repo);
    return this.getClient(ref.provider).getBranchHeadSha(ref, branch, opts);
  }

  /**
   * リポジトリに紐づかない入口: プロジェクト作成ウィザードのようにまだ
   * ProjectRepository が存在しない状態でも、プロバイダにアクセス可能な
   * リポジトリ一覧を問い合わせられる（{@link toRepoRef} は登録済み
   * リポジトリを前提とするため使えない）。
   */
  async listAccessibleRepositories(provider: RepoRef['provider'], token?: string | null): Promise<ListAccessibleRepositoriesResult> {
    return this.getClient(provider).listAccessibleRepositories(token ?? null);
  }
}
