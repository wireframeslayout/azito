// The title and body of the one PR of a batch. The titles of the threads may be someone else's words: in the body each is
// a code span, where nothing is formatted, mentioned or taken as a word that closes an issue.
import { createHash } from 'crypto';

/** A title is cut to this many characters where it stands in the body. */
const ITEM_TITLE_MAX = 100;
/** GitHub takes 65,536 characters; the list is cut short of that, the lines that close issues are all kept. */
export const BODY_MAX = 60_000;

const HIDDEN = /[\p{Default_Ignorable_Code_Point}\p{Cc}\p{Cf}\p{Co}\p{Cs}\u2800]/gu;

export interface BatchPullItem {
  threadId: number;
  title: string;
  skipped: boolean;
  /** Why it was skipped: the hub's own words, possibly with names after them. */
  reason: string | null;
  /** The issue of this repository the sub-thread was made from; null where there is none. */
  issueNumber: number | null;
  /** How many untracked files its push left out. Their names may be someone else's words, and stay out of the body. */
  leftFiles: number;
}

export interface BatchPullSource {
  taskId: number;
  title: string;
  /** Someone outside wrote the parent's title. */
  outside: boolean;
  items: readonly BatchPullItem[];
}

/** On one line, with nothing that cannot be seen, cut to `max` characters. */
function plain(text: string, max: number): string {
  const chars = [...text.replace(/\s+/g, ' ').replace(HIDDEN, '').trim()];
  return chars.length > max ? `${chars.slice(0, max).join('')}…` : chars.join('');
}

function codeSpan(text: string): string {
  const longest = Math.max(0, ...(text.match(/`+/g) ?? []).map((run) => run.length));
  const fence = '`'.repeat(longest + 1);
  const pad = text.startsWith('`') || text.endsWith('`') ? ' ' : '';
  return `${fence}${pad}${text}${pad}${fence}`;
}

/** The words of a reason without the names after them, which may be paths or branches of this machine. */
function reasonCode(reason: string): string {
  const [first, second] = reason.split(':').map((part) => part.trim());
  return (first === 'merge_check' || first === 'resume_changed') && second !== undefined ? `${first}: ${second}` : first;
}

function lineOf({ threadId, title, skipped, reason, leftFiles }: BatchPullItem): string {
  const why = skipped && reason !== null ? ` — ${codeSpan(reasonCode(reason))}` : '';
  // Not `#12`, which a forge reads as an issue of its own.
  const left = !skipped && leftFiles > 0 ? ` (${leftFiles} file(s) not committed)` : '';
  return `- Thread ${threadId}: ${codeSpan(plain(title, ITEM_TITLE_MAX) || '(no title)')}${why}${left}`;
}

function listWithin(items: readonly BatchPullItem[], room: number): string[] {
  const lines: string[] = [];
  let used = 0;
  for (const [index, item] of items.entries()) {
    const line = lineOf(item);
    used += line.length + 1;
    if (used > room) return [...lines, `- … and ${items.length - index} more`];
    lines.push(line);
  }
  return lines;
}

/** The last line of a body the hub wrote: what it wrote above it, as a digest, so that a body that was edited shows. */
const MARK = /\n\n<!-- azito-batch: ([0-9a-f]{64}) -->$/;

const digest = (text: string): string => createHash('sha256').update(text).digest('hex');
const marked = (text: string): string => `${text}\n\n<!-- azito-batch: ${digest(text)} -->`;

/** Whether a PR's body is still as the hub wrote it: only such a body is written over by a later run. */
export function isAsTheHubWroteIt(body: string): boolean {
  // A forge may keep the line ends its own way.
  const read = body.replace(/\r\n/g, '\n').trimEnd();
  const found = MARK.exec(read);
  return found !== null && digest(read.slice(0, found.index)) === found[1];
}

export function batchPullRequestContent({ taskId, title, outside, items }: BatchPullSource): { title: string; body: string } {
  const taken = items.filter((item) => !item.skipped);
  const skipped = items.filter((item) => item.skipped);
  // A skipped sub-thread closes nothing: its work is not in.
  const closes = [...new Set(taken.flatMap((item) => (item.issueNumber === null ? [] : [item.issueNumber])))]
    .map((number) => `Closes #${number}`);
  const tail = [...(closes.length > 0 ? [closes.join('\n')] : []), '----', `AZITO task ${taskId}`].join('\n\n');
  const room = (BODY_MAX - tail.length - 600) / (skipped.length > 0 ? 2 : 1);
  const section = (heading: string, listed: readonly BatchPullItem[]): string[] => (
    listed.length === 0 ? [] : [`## ${heading} (${listed.length})\n\n${listWithin(listed, room).join('\n')}`]
  );
  // A title takes no formatting, and a forge reads references and URLs in it: someone else's words go into the body.
  const head = outside ? [`From the thread: ${codeSpan(plain(title, ITEM_TITLE_MAX) || '(no title)')}`] : [];
  return {
    title: outside ? `AZITO task ${taskId}` : title,
    body: marked([...head, ...section('Taken in', taken), ...section('Skipped', skipped), tail].join('\n\n')),
  };
}
