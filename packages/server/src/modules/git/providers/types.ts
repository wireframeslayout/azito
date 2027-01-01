/** Provider操作の対象リポジトリ参照。境界（ExecuteTaskUseCase/routes）で解決して下流に渡す */
export interface RepoRef {
  provider: 'github' | 'gitlab';
  owner: string;
  repoName: string;
  /** リポジトリのwebページURL。self-hostedのbaseUrl導出に使う */
  url: string | null;
  token: string | null;
}

export interface RemoteIssue {
  number: number;
  title: string;
  body: string | null;
  state: string;
  labels: { name: string; color: string }[];
  /** `id` is the service's number for the user, which stays when the name changes. Null where it is not said. */
  user: { login: string; avatarUrl: string; id: number | null };
  /** Written through an app, or possibly: also where the service does not say. */
  viaApp: boolean;
  /** Brought in from elsewhere (an import, a mail), or possibly: also where the service does not say. */
  fromElsewhere: boolean;
  isPullRequest: boolean;
  createdAt: string;
  updatedAt: string;
  htmlUrl: string;
}

/** A read the hub makes on its own: it is given up after a while, and a moved repository is not followed. */
export interface RequestOptions {
  /** Stops the request; one that has not been sent yet is not sent. */
  signal?: AbortSignal;
}

export interface WatchReadOptions {
  signal?: AbortSignal;
  /** The redirect of a moved issue or repository is answered as its 3xx status instead of being followed. */
  noRedirect?: boolean;
}

/** A provider's refusal, with what it says of when to ask again. */
export class GitProviderHttpError extends Error {
  constructor(message: string, readonly status: number, readonly retryAfterMs: number | null) {
    super(message);
    this.name = 'GitProviderHttpError';
  }
}

export interface GetIssueOptions extends WatchReadOptions {
  /** trueの場合キャッシュ読み取りをスキップして常に最新を取得する */
  fresh?: boolean;
}

export interface ListIssuesOptions extends WatchReadOptions {
  /** Oldest first instead of last updated first: what is added while pages are read comes at the end. */
  oldestFirst?: boolean;
  state?: 'open' | 'closed' | 'all';
  labels?: string;
  page?: number;
  perPage?: number;
  /** trueの場合キャッシュ読み取りをスキップして常に最新を取得する */
  fresh?: boolean;
}

export type RemoteUserKind = 'user' | 'bot';

export interface RemoteUser {
  id: number;
  login: string;
  kind: RemoteUserKind;
}

/**
 * Who wrote an issue's words, with the words as they were in the same answer. `clean`: the service's record shows that
 * nobody but the author has written the title or the body, and that the issue was opened where it is. Anything that
 * cannot be told is `unknown`.
 */
export interface IssueProvenance {
  title: string;
  body: string | null;
  authorId: number | null;
  authorKind: RemoteUserKind | null;
  verdict: 'clean' | 'edited_by_other' | 'moved' | 'unknown';
}

export interface ListIssuesResult {
  issues: RemoteIssue[];
  page: number;
  hasMore: boolean;
}

export interface RemotePullRequest {
  number: number;
  title: string;
  body: string | null;
  state: 'open' | 'closed' | 'merged';
  user: { login: string; avatarUrl: string | null };
  labels: { name: string; color: string }[];
  htmlUrl: string;
  headBranch: string;
  /** The head branch is in another repository than the one asked. Null: the provider did not say (a deleted fork). */
  fromFork: boolean | null;
  baseBranch: string;
  draft: boolean;
  createdAt: string;
  updatedAt: string;
}

export interface ListPullRequestsOptions {
  state?: 'open' | 'closed' | 'all';
  page?: number;
  perPage?: number;
  /** trueの場合キャッシュ読み取りをスキップして常に最新を取得する */
  fresh?: boolean;
}

export interface ListPullRequestsResult {
  pullRequests: RemotePullRequest[];
  page: number;
  hasMore: boolean;
}

export interface CreatePullRequestParams {
  head: string;
  base?: string;
  title: string;
  body?: string;
}

/**
 * アクセス可能なリポジトリ1件分のサマリ。プロジェクト作成ウィザードの候補提示
 * （リポジトリ選択API）専用。トークンやレスポンス全体は含めず、clone/表示に
 * 必要な最小フィールドのみを持つ。
 */
export interface RemoteRepositorySummary {
  provider: 'github' | 'gitlab';
  owner: string;
  repoName: string;
  /** cloneに使えるhttps URL */
  httpsUrl: string;
  defaultBranch: string;
  private: boolean;
  updatedAt: string;
}

export interface ListAccessibleRepositoriesResult {
  repositories: RemoteRepositorySummary[];
  /** ページ上限に達し、まだ取得しきれていないリポジトリがある可能性がある場合true */
  truncated: boolean;
}

export interface IGitProviderClient {
  /** Whether requests for the repository would carry a key. Asks nothing of the network. */
  hasCredential(ref: RepoRef): boolean;
  listIssues(ref: RepoRef, opts?: ListIssuesOptions): Promise<ListIssuesResult>;
  searchIssues(ref: RepoRef, query: string): Promise<RemoteIssue[]>;
  getIssue(ref: RepoRef, issueNumber: number, opts?: GetIssueOptions): Promise<RemoteIssue>;
  /** Null when there is no such user, or one with no number: an organization is none. Rejects when it cannot be read. */
  getUserByLogin(ref: RepoRef, login: string, opts?: WatchReadOptions): Promise<RemoteUser | null>;
  /** Never cached. Rejects when it cannot be read, also without a key. */
  getIssueProvenance(ref: RepoRef, issueNumber: number, opts?: WatchReadOptions): Promise<IssueProvenance>;
  /** Whether someone outside the repository's members can read it, and so write an issue there. Rejects when it cannot be read. */
  isPublicRepository(ref: RepoRef, opts?: WatchReadOptions): Promise<boolean>;
  listPullRequests(ref: RepoRef, opts?: ListPullRequestsOptions): Promise<ListPullRequestsResult>;
  getPullRequest(ref: RepoRef, prNumber: number): Promise<RemotePullRequest>;
  /** 指定ブランチをheadとするopen PR/MRを返す（無ければnull） */
  findPullRequestByBranch(ref: RepoRef, branch: string, opts?: RequestOptions): Promise<RemotePullRequest | null>;
  /** The repository's default branch. Rejects when the repository cannot be read. */
  getDefaultBranch(ref: RepoRef, opts?: RequestOptions): Promise<string>;
  /** PR/MRを作成して返す */
  createPullRequest(ref: RepoRef, params: CreatePullRequestParams, opts?: RequestOptions): Promise<RemotePullRequest>;
  updatePullRequestBody(ref: RepoRef, number: number, body: string, opts?: RequestOptions): Promise<void>;
  /** ブランチの HEAD SHA を返す。ブランチ不在なら null、リポジトリ不在なら throw */
  getBranchHeadSha(ref: RepoRef, branch: string, opts?: RequestOptions): Promise<string | null>;
  /**
   * 認証中ユーザーがアクセス可能なリポジトリを一覧する（プロジェクト未登録の
   * 状態で呼ぶための、RepoRefに紐づかない入口）。ページ上限あり
   * （{@link ListAccessibleRepositoriesResult.truncated} 参照）。
   */
  listAccessibleRepositories(token: string | null): Promise<ListAccessibleRepositoriesResult>;
}
