// A provider's issues as the hub reads them, held in memory: pages, one issue and whether the repository is public.
import { GitProviderHttpError, type ListIssuesOptions, type ListIssuesResult, type RemoteIssue } from '../../git/providers/types';

export interface FakeIssue {
  title: string;
  body: string;
  labels?: string[];
  state?: 'open' | 'closed';
  author?: string;
}

export class FakeIssues {
  private readonly issues = new Map<number, Required<FakeIssue>>();
  isPublic = false;
  /** Pages hold this many, whatever is asked. */
  pageSize = 100;
  /** Thrown by every read while set. */
  failure: Error | null = null;
  reads = { list: 0, get: 0 };
  /** Run after a page or an issue is put together, before it is handed over. */
  onRead: ((what: 'list' | 'get', page: number) => void | Promise<void>) | null = null;

  put(number: number, issue: FakeIssue): void {
    this.issues.set(number, { labels: ['ready'], state: 'open', author: 'someone', ...issue });
  }

  edit(number: number, change: Partial<FakeIssue>): void {
    this.issues.set(number, { ...this.issues.get(number)!, ...change });
  }

  remove(number: number): void {
    this.issues.delete(number);
  }

  async listIssues(_repo: unknown, opts: ListIssuesOptions = {}): Promise<ListIssuesResult> {
    this.reads.list += 1;
    if (this.failure) throw this.failure;
    const page = opts.page ?? 1;
    const open = [...this.issues].filter(([, issue]) => issue.state === 'open').sort(([a], [b]) => a - b);
    const found = open.slice((page - 1) * this.pageSize, page * this.pageSize).map(([number, issue]) => remote(number, issue));
    await this.onRead?.('list', page);
    return { issues: found, page, hasMore: page * this.pageSize < open.length };
  }

  async getIssue(_repo: unknown, number: number): Promise<RemoteIssue> {
    this.reads.get += 1;
    if (this.failure) throw this.failure;
    const issue = this.issues.get(number);
    if (!issue) throw new GitProviderHttpError('GitHub API 404: Not Found', 404, null);
    const found = remote(number, issue);
    await this.onRead?.('get', 1);
    return found;
  }

  async isPublicRepository(): Promise<boolean> {
    if (this.failure) throw this.failure;
    return this.isPublic;
  }
}

const remote = (number: number, issue: Required<FakeIssue>): RemoteIssue => ({
  number, title: issue.title, body: issue.body, state: issue.state,
  labels: issue.labels.map((name) => ({ name, color: '' })),
  user: { login: issue.author, avatarUrl: '' },
  createdAt: '2026-01-01T00:00:00Z', updatedAt: '2026-01-01T00:00:00Z',
  htmlUrl: `https://github.com/owner/repo/issues/${number}`,
});
