// What GitLab says of an issue's title and body. It keeps no list of editors: `lockVersion` counts the writes of either, and
// a move or a clone is a system note. A note of a move from a project the key cannot read is not given out.
import { graphqlRead } from './graphqlRead';
import type { IssueProvenance, RepoRef, WatchReadOptions } from './types';

const QUERY = `query($path: ID!, $iid: String!) {
  project(fullPath: $path) {
    issue(iid: $iid) {
      title description lockVersion
      author { id bot }
      notes(filter: ONLY_ACTIVITY, first: 100) { pageInfo { hasNextPage } nodes { systemNoteMetadata { action } } }
    }
  }
}`;

/** What a system note may be about without saying that the text or its place changed. Anything else is not known. */
const HARMLESS_ACTIONS: ReadonlySet<string> = new Set([
  'assignee', 'branch', 'closed', 'commit', 'confidential', 'cross_reference', 'designs_added', 'designs_modified', 'designs_removed',
  'discussion', 'due_date', 'duplicate', 'health_status', 'iteration', 'label', 'locked', 'merge', 'merged', 'milestone', 'opened',
  'relate', 'relate_to_child', 'relate_to_parent', 'reviewer', 'severity', 'start_date_or_due_date', 'status', 'time_tracking',
  'unlocked', 'unrelate', 'unrelate_from_child', 'unrelate_from_parent', 'visible', 'weight', 'work_item_status',
  'epic_issue_added', 'issue_added_to_epic', 'epic_issue_removed', 'issue_removed_from_epic', 'issue_changed_epic',
]);

interface Note {
  systemNoteMetadata: { action: string | null } | null;
}

interface Issue {
  title: string;
  description: string | null;
  lockVersion: number | null;
  author: { id: string; bot: boolean | null } | null;
  notes: { pageInfo?: { hasNextPage?: boolean }; nodes?: Array<Note | null> };
}

function verdictOf({ lockVersion, notes }: Issue): IssueProvenance['verdict'] {
  if (notes?.pageInfo?.hasNextPage !== false || !Array.isArray(notes.nodes)) return 'unknown';
  const actions = notes.nodes.map((note) => note?.systemNoteMetadata?.action ?? null);
  if (actions.some((action) => action === 'moved' || action === 'cloned')) return 'moved';
  if (typeof lockVersion !== 'number') return 'unknown';
  if (lockVersion !== 0) return 'edited_by_other';
  return actions.every((action) => action !== null && HARMLESS_ACTIONS.has(action)) ? 'clean' : 'unknown';
}

const userId = (gid: string | undefined): number | null => {
  const found = /^gid:\/\/gitlab\/User\/(\d+)$/.exec(gid ?? '');
  return found ? Number(found[1]) : null;
};

export async function readGitLabProvenance(
  url: string, token: string | null, { owner, repoName }: RepoRef, number: number, opts: WatchReadOptions,
): Promise<IssueProvenance> {
  if (!token) throw new Error('No key to read the record of edits with');
  const variables = { path: `${owner}/${repoName}`, iid: String(number) };
  const data = await graphqlRead(url, { 'PRIVATE-TOKEN': token }, 'ratelimit', QUERY, variables, opts);
  const issue = (data as { project?: { issue?: Issue | null } | null } | undefined)?.project?.issue;
  if (!issue || typeof issue.title !== 'string') throw new Error('The record of the issue was not answered');
  const bot = issue.author?.bot;
  return {
    title: issue.title,
    body: issue.description,
    authorId: userId(issue.author?.id),
    authorKind: bot === true ? 'bot' : bot === false ? 'user' : null,
    verdict: verdictOf(issue),
  };
}
