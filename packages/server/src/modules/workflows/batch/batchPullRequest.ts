// The title and body of the one PR of a batch. The titles of the sub-threads may be someone else's words: in the body
// each is a code span, where nothing is formatted, mentioned or taken as a word that closes an issue.

/** A title of a sub-thread is cut to this many characters in the list. */
const ITEM_TITLE_MAX = 100;
/** A PR title made from someone else's words is cut to this many characters. */
const OUTSIDE_TITLE_MAX = 200;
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

function lineOf({ threadId, title, skipped, reason }: BatchPullItem): string {
  const why = skipped && reason !== null ? ` — ${codeSpan(reasonCode(reason))}` : '';
  // Not `#12`, which a forge reads as an issue of its own.
  return `- Thread ${threadId}: ${codeSpan(plain(title, ITEM_TITLE_MAX) || '(no title)')}${why}`;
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

export function batchPullRequestContent({ taskId, title, outside, items }: BatchPullSource): { title: string; body: string } {
  const taken = items.filter((item) => !item.skipped);
  const skipped = items.filter((item) => item.skipped);
  // A skipped sub-thread closes nothing: its work is not in.
  const closes = [...new Set(taken.flatMap((item) => (item.issueNumber === null ? [] : [item.issueNumber])))]
    .map((number) => `Closes #${number}`);
  const tail = [...(closes.length > 0 ? [closes.join('\n')] : []), '----', `AZITO task ${taskId}`].join('\n\n');
  const room = (BODY_MAX - tail.length - 200) / (skipped.length > 0 ? 2 : 1);
  const section = (heading: string, listed: readonly BatchPullItem[]): string[] => (
    listed.length === 0 ? [] : [`## ${heading} (${listed.length})\n\n${listWithin(listed, room).join('\n')}`]
  );
  return {
    // A title takes no formatting: someone else's is kept from mentioning and from closing by what it is written with.
    title: outside ? plain(title, OUTSIDE_TITLE_MAX).replaceAll('@', '＠').replaceAll('#', '＃') || `AZITO task ${taskId}` : title,
    body: [...section('Taken in', taken), ...section('Skipped', skipped), tail].join('\n\n'),
  };
}
