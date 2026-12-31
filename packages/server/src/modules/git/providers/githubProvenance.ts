// What GitHub's record says of who wrote an issue's title and body. Only GraphQL has it, and only with a key.
import { graphqlRead } from './graphqlRead';
import type { IssueProvenance, RemoteUserKind, RepoRef, WatchReadOptions } from './types';

const ACTOR = '{ __typename ... on User { databaseId } ... on Bot { databaseId } }';

const QUERY = `query($owner: String!, $name: String!, $number: Int!) {
  repository(owner: $owner, name: $name) {
    issue(number: $number) {
      title body lastEditedAt
      author ${ACTOR}
      userContentEdits(first: 100) { pageInfo { hasNextPage } nodes { editor ${ACTOR} } }
      timelineItems(first: 100, itemTypes: [RENAMED_TITLE_EVENT, TRANSFERRED_EVENT, CONVERTED_FROM_DRAFT_EVENT, CONVERTED_NOTE_TO_ISSUE_EVENT]) {
        pageInfo { hasNextPage }
        nodes { __typename ... on RenamedTitleEvent { actor ${ACTOR} } }
      }
    }
  }
}`;

type Actor = { __typename?: string; databaseId?: number | null } | null;

interface Page<T> {
  pageInfo?: { hasNextPage?: boolean };
  nodes?: T[];
}

interface Issue {
  title: string;
  body: string | null;
  lastEditedAt: string | null;
  author: Actor;
  userContentEdits: Page<{ editor: Actor } | null>;
  timelineItems: Page<{ __typename: string; actor?: Actor } | null>;
}

const kindOf = (actor: Actor): RemoteUserKind | null => (
  actor?.__typename === 'User' ? 'user' : actor?.__typename === 'Bot' ? 'bot' : null
);

/** All of a list, or null when it was cut short or is not as expected. */
function whole<T>(page: Page<T | null> | undefined): T[] | null {
  if (page?.pageInfo?.hasNextPage !== false || !Array.isArray(page.nodes)) return null;
  return page.nodes.every((node) => node !== null) ? page.nodes as T[] : null;
}

function verdictOf(issue: Issue): IssueProvenance['verdict'] {
  const edits = whole(issue.userContentEdits);
  const events = whole(issue.timelineItems);
  const author = issue.author;
  if (!edits || !events || kindOf(author) === null || typeof author!.databaseId !== 'number') return 'unknown';
  // Also an issue made of a draft or of a card: who wrote its words is not said.
  if (events.some((event) => event.__typename !== 'RenamedTitleEvent')) return 'moved';
  // Said to be edited, with no record of by whom.
  if (issue.lastEditedAt !== null && edits.length === 0) return 'unknown';
  const writers = [...edits.map((edit) => edit.editor), ...events.map((event) => event.actor ?? null)];
  if (writers.some((writer) => writer === null)) return 'unknown';
  const byAuthor = writers.every((writer) => writer!.__typename === author!.__typename && writer!.databaseId === author!.databaseId);
  return byAuthor ? 'clean' : 'edited_by_other';
}

export async function readGitHubProvenance(
  url: string, token: string | null, { owner, repoName }: RepoRef, number: number, opts: WatchReadOptions,
): Promise<IssueProvenance> {
  if (!token) throw new Error('No key to read the record of edits with');
  const data = await graphqlRead(url, { Authorization: `Bearer ${token}` }, 'x-ratelimit', QUERY, { owner, name: repoName, number }, opts);
  const issue = (data as { repository?: { issue?: Issue | null } | null } | undefined)?.repository?.issue;
  if (!issue || typeof issue.title !== 'string' || issue.lastEditedAt === undefined) throw new Error('The record of edits was not answered');
  return {
    title: issue.title,
    body: issue.body,
    authorId: issue.author?.databaseId ?? null,
    authorKind: kindOf(issue.author),
    verdict: verdictOf(issue),
  };
}
