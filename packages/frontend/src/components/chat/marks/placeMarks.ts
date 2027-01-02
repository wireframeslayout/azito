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

/** Named by the entry it stands after: what joins the row later, also of the same second, keeps it the same row. */
function markRow(positions: readonly MarkPosition[], above: TranscriptEntry): TranscriptEntry {
  const ids = (kind: keyof ThreadMarkIds) => positions.filter((position) => position.kind === kind).map((position) => position.id);
  return {
    uuid: `thread-marks:${above.uuid}`,
    type: 'system',
    systemKind: 'inserted',
    timestamp: above.timestamp,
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
 * made after its last one. While the conversation is at work (`running`), nothing is put at the end of its current record:
 * a row there would move down under the finger as the reply goes on. An earlier record does not grow.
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
  /** What goes between the entry placed last and the one after it. */
  let from = 0;
  let above: TranscriptEntry | null = null;
  const take = (reached: (seconds: number) => boolean) => {
    while (next < waiting.length && reached(secondsOf(waiting[next].at))) next += 1;
  };
  const flush = () => {
    if (next === from || above === null) return;
    placed.push(markRow(waiting.slice(from, next), above));
    from = next;
  };
  let clock: number | null = null;
  entries.forEach((entry, index) => {
    if (entry.timestamp) clock = secondsOf(entry.timestamp);
    if (entry.type === 'user' || entry.type === 'command') {
      const said = clock;
      if (said !== null) take((made) => made < said);
    }
    flush();
    placed.push(entry);
    above = entry;
    const ended = clock;
    if (ended !== null && entry.turnEnd && !continues(entry, entries[index + 1])) take((made) => made <= ended);
  });
  if (closed || !running) take(() => true);
  flush();
  return next > 0 ? placed : entries;
}
