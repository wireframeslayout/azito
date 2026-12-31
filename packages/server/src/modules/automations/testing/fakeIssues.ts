// A provider's issues as the hub reads them, held in memory: pages, one issue, who wrote what and whether the repository is
// public.
import {
  GitProviderHttpError, type IssueProvenance, type ListIssuesOptions, type ListIssuesResult, type RemoteIssue, type RemoteUser,
  type RemoteUserKind,
} from '../../git/providers/types';

export interface FakeIssue {
  title: string;
  body: string;
  labels?: string[];
  state?: 'open' | 'closed';
  author?: string;
  viaApp?: boolean;
  imported?: boolean;
  transferred?: boolean;
  isPullRequest?: boolean;
  /** The users who wrote the title or the body after it was opened. */
  editors?: number[];
}

export class FakeIssues {
  private readonly issues = new Map<number, Required<FakeIssue>>();
  /** By the name each has now. */
  private readonly users = new Map<string, { id: number; kind: RemoteUserKind }>();
  private nextId = 100;
  isPublic = false;
  /** Pages hold this many, whatever is asked. */
  pageSize = 100;
  /** Thrown by every read while set. */
  failure: Error | null = null;
  /** Thrown by every read of a record of edits while set. */
  recordFailure: Error | null = null;
  reads = { list: 0, get: 0, record: 0 };
  /** Run after a page or an issue is put together, before it is handed over. */
  onRead: ((what: 'list' | 'get', page: number) => void | Promise<void>) | null = null;

  user(login: string, kind: RemoteUserKind = 'user'): number {
    const known = this.users.get(login);
    if (known) return known.id;
    this.nextId += 1;
    this.users.set(login, { id: this.nextId, kind });
    return this.nextId;
  }

  /** The user keeps their number under a new name, and their issues say it. */
  rename(from: string, to: string): void {
    const held = this.users.get(from)!;
    this.users.delete(from);
    this.users.set(to, held);
    for (const issue of this.issues.values()) if (issue.author === from) issue.author = to;
  }

  /** The user is gone, and the name is free for another. */
  leave(login: string): void {
    this.users.delete(login);
  }

  put(number: number, issue: FakeIssue): void {
    this.issues.set(number, {
      labels: ['ready'], state: 'open', author: 'someone', viaApp: false, imported: false, transferred: false, isPullRequest: false,
      editors: [], ...issue,
    });
    this.user(this.issues.get(number)!.author);
  }

  edit(number: number, change: Partial<FakeIssue>): void {
    this.issues.set(number, { ...this.issues.get(number)!, ...change });
  }

  /** `editor` rewrites the words, and the record keeps who did. */
  rewrite(number: number, editor: string, change: Partial<Pick<FakeIssue, 'title' | 'body'>>): void {
    this.edit(number, { ...change, editors: [...this.issues.get(number)!.editors, this.user(editor)] });
  }

  remove(number: number): void {
    this.issues.delete(number);
  }

  async listIssues(_repo: unknown, opts: ListIssuesOptions = {}): Promise<ListIssuesResult> {
    this.reads.list += 1;
    if (this.failure) throw this.failure;
    const page = opts.page ?? 1;
    const open = [...this.issues].filter(([, issue]) => issue.state === 'open').sort(([a], [b]) => a - b);
    const found = open.slice((page - 1) * this.pageSize, page * this.pageSize).map(([number, issue]) => this.remote(number, issue));
    await this.onRead?.('list', page);
    return { issues: found, page, hasMore: page * this.pageSize < open.length };
  }

  async getIssue(_repo: unknown, number: number): Promise<RemoteIssue> {
    this.reads.get += 1;
    if (this.failure) throw this.failure;
    const issue = this.issues.get(number);
    if (!issue) throw new GitProviderHttpError('GitHub API 404: Not Found', 404, null);
    const found = this.remote(number, issue);
    await this.onRead?.('get', 1);
    return found;
  }

  async getIssueProvenance(_repo: unknown, number: number): Promise<IssueProvenance> {
    this.reads.record += 1;
    const failure = this.recordFailure ?? this.failure;
    if (failure) throw failure;
    const issue = this.issues.get(number);
    if (!issue) throw new GitProviderHttpError('GraphQL refused (HTTP 200)', 200, null);
    const author = this.users.get(issue.author);
    const byOthers = issue.editors.some((editor) => editor !== author?.id);
    return {
      title: issue.title,
      body: issue.body,
      authorId: author?.id ?? null,
      authorKind: author?.kind ?? null,
      verdict: issue.transferred ? 'moved' : byOthers ? 'edited_by_other' : 'clean',
    };
  }

  async getUserByLogin(_repo: unknown, login: string): Promise<RemoteUser | null> {
    if (this.failure) throw this.failure;
    const found = this.users.get(login);
    return found ? { ...found, login } : null;
  }

  async isPublicRepository(): Promise<boolean> {
    if (this.failure) throw this.failure;
    return this.isPublic;
  }

  private remote(number: number, issue: Required<FakeIssue>): RemoteIssue {
    return {
      number, title: issue.title, body: issue.body, state: issue.state,
      labels: issue.labels.map((name) => ({ name, color: '' })),
      user: { login: issue.author, avatarUrl: '', id: this.users.get(issue.author)?.id ?? null },
      viaApp: issue.viaApp,
      fromElsewhere: issue.imported,
      isPullRequest: issue.isPullRequest,
      createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
      htmlUrl: `https://github.com/owner/repo/issues/${number}`,
    };
  }
}
