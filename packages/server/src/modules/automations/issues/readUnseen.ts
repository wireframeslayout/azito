// The issues nothing was made of, oldest first, as far as there is room for them.
import { GitProviderHttpError, type RemoteIssue } from '../../git/providers/types';
import type { ProjectRepositoryWithToken } from '../../projects/Project';
import type { FireInput } from '../AutomationFire';
import { issueInput, issueKey } from './issueInput';
import { openIssuePages, readFailure, type IssueReader } from './readOpenIssues';

export interface Unseen {
  key: string;
  issue: RemoteIssue;
  input: FireInput;
  tooLarge: boolean;
}

/** What one read came to. */
export interface UnseenRead {
  found: Unseen[];
  /** The page to go on from: one with an issue not taken, or not read at all. Null when the last one was read. */
  resume: number | null;
  /** How long the provider asked to be left alone where the read was cut short. */
  waitMs: number | null;
}

export interface Room {
  /** Whether there is room for this one, which it then takes. */
  take(issue: RemoteIssue, key: string): boolean;
  full(): boolean;
}

export interface UnseenSource {
  reader: Pick<IssueReader, 'listIssues'>;
  repository: ProjectRepositoryWithToken;
  labels: string[];
  from: number;
  seen: ReadonlyMap<string, unknown>;
  room: Room;
  fetchedAt(): string;
  warn(message: string): void;
}

/**
 * Those dealt with are read past, however many they are. A read cut short keeps what it got; one of which not one page
 * could be read rejects.
 */
export async function readUnseen({ reader, repository, labels, from, seen, room, fetchedAt, warn }: UnseenSource): Promise<UnseenRead> {
  let next = from;
  let leftFrom: number | null = null;
  const found = new Map<string, Unseen>();
  const read = (resume: number | null, waitMs: number | null): UnseenRead => ({ found: [...found.values()], resume, waitMs });
  try {
    for await (const { page, issues, last } of openIssuePages(reader, repository, labels, from)) {
      next = page;
      const byNumber = new Map(issues.map((issue) => [issue.number, issue]));
      for (const number of [...byNumber.keys()].sort((a, b) => a - b)) {
        const key = issueKey(repository.id, number);
        if (seen.has(key) || found.has(key)) continue;
        const issue = byNumber.get(number)!;
        const copy = issueInput(repository, issue, fetchedAt());
        if (!copy.tooLarge && !room.take(issue, key)) {
          leftFrom ??= page;
          continue;
        }
        found.set(key, { key, issue, ...copy });
        // The rest of this page is for the next read.
        if (room.full()) return read(leftFrom ?? page, null);
      }
      next = page + 1;
      if (last) return read(null, null);
    }
    return read(null, null);
  } catch (err) {
    if (next === from) throw err;
    warn(`[automations] a read of issues stopped at page ${next} (${readFailure(err)})`);
    return read(leftFrom ?? next, err instanceof GitProviderHttpError ? err.retryAfterMs : null);
  }
}
