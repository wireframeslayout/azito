import type { ThreadMarks } from '@azito/contract';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';

/** What one row of marks stands for. The rest is looked up when it is drawn, so that a change of state redraws the row only. */
export interface ThreadMarkIds {
  actions: number[];
  subthreads: number[];
}

export interface MarkPosition {
  kind: keyof ThreadMarkIds;
  id: number;
  at: string;
}

/** What one conversation made, oldest first. */
export function positionsOf(marks: ThreadMarks, sessionId: number): MarkPosition[] {
  return [
    ...marks.actions.filter((mark) => mark.sessionId === sessionId).map(({ id, at }) => ({ kind: 'actions' as const, id, at })),
    ...marks.subthreads.filter((mark) => mark.sessionId === sessionId).map(({ threadId, at }) => ({ kind: 'subthreads' as const, id: threadId, at })),
  ].sort((a, b) => secondsOf(a.at) - secondsOf(b.at));
}

/** To the second, as the messages between conversations are placed. */
function secondsOf(timestamp: string): number {
  return Math.floor(Date.parse(timestamp) / 1000);
}

function markRow(positions: readonly MarkPosition[], timestamp: string | null): TranscriptEntry {
  const ids = (kind: keyof ThreadMarkIds) => positions.filter((position) => position.kind === kind).map((position) => position.id);
  return {
    uuid: `thread-marks:${positions[0].kind}:${positions[0].id}`,
    type: 'system',
    systemKind: 'inserted',
    timestamp,
    blocks: [],
    threadMarks: { actions: ids('actions'), subthreads: ids('subthreads') },
  };
}

/** Whether the reply that ends with `entry` goes on: a reply may be written as several lines of one message. */
function continues(entry: TranscriptEntry, next: TranscriptEntry | undefined): boolean {
  return next?.turnEnd === true && entry.messageId !== undefined && next.messageId === entry.messageId;
}

/**
 * The entries with a row after each reply in which something was made: at the end of that turn, or before what was said
 * next. What was made before the first entry read is left out, and so is, in an earlier conversation (`closed`), what was
 * made after its last one. While the conversation is at work (`running`), nothing is put at the end: a row there would move
 * down under the finger as the reply goes on.
 */
export function placeMarks(
  entries: TranscriptEntry[],
  positions: readonly MarkPosition[],
  { closed, running }: { closed: boolean; running: boolean },
): TranscriptEntry[] {
  const times = entries.flatMap((entry) => (entry.timestamp ? [secondsOf(entry.timestamp)] : []));
  if (times.length === 0) return entries;
  const first = times[0];
  const last = times[times.length - 1];
  const waiting = positions.filter(({ at }) => secondsOf(at) >= first && (!closed || secondsOf(at) <= last));
  if (waiting.length === 0) return entries;

  const placed: TranscriptEntry[] = [];
  let next = 0;
  let above: string | null = null;
  const put = (reached: (seconds: number) => boolean) => {
    const from = next;
    while (next < waiting.length && reached(secondsOf(waiting[next].at))) next += 1;
    if (next > from) placed.push(markRow(waiting.slice(from, next), above));
  };
  entries.forEach((entry, index) => {
    const at = entry.timestamp ?? above;
    const seconds = at === null ? null : secondsOf(at);
    if (seconds !== null && (entry.type === 'user' || entry.type === 'command')) put((made) => made < seconds);
    placed.push(entry);
    above = at;
    if (seconds !== null && entry.turnEnd && !continues(entry, entries[index + 1])) put((made) => made <= seconds);
  });
  if (!running) put(() => true);
  return next > 0 ? placed : entries;
}
