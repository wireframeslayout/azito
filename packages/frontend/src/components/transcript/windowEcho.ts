import { stripReferenceBlock, takeAttachmentPaths } from '@azito/shared';
import type { TranscriptBlock, TranscriptEntry } from './transcriptTypes';

/** How long an accepted message may stay out of the record before its sending mark is dropped (a conversation may not log it). */
export const ECHO_QUIET_MS = 30_000;

/** A message the pane accepted, shown until the record has it. Kept in memory only (the window-input API is not idempotent). */
export interface AcceptedEcho {
  /** Key of the bubble; never sent anywhere. */
  localId: string;
  text: string;
  /**
   * The record position at send time, without the entries loaded older at the front (`index - prepended`). Only user
   * entries at or after it can be this message: earlier ones were already in the record, and older entries put in front
   * have a negative position and never shift it.
   */
  afterOffset: number;
  /** Epoch ms when the pane accepted it. */
  acceptedAt: number;
  /** Sent over text the pane's input already showed: the recorded message may only end with `text`. */
  addedToInput: boolean;
  /** Records before it were taken by other echoes: not looked at, though they still count as later messages. */
  matchFrom?: number;
}

export function normalizeEchoText(text: string): string {
  return stripReferenceBlock(text.replace(/\r\n?/g, '\n')).trim();
}

/** A message as the record has it: its text, and the attachments the record took out of that text. */
interface Recorded {
  text: string;
  attached: ReadonlySet<string>;
}

/** What the user typed to make this entry: a message, or a local command the agent records as its own kind of entry. */
function sentTextOf(entry: TranscriptEntry): Recorded | null {
  if (entry.type === 'command') return entry.commandName ? { text: normalizeEchoText(entry.commandName), attached: new Set() } : null;
  if (entry.type !== 'user') return null;
  const attached = new Set(entry.blocks.flatMap((block) => (block.kind === 'media' && block.mediaId.startsWith('att:') ? [block.mediaId.slice('att:'.length)] : [])));
  const text = normalizeEchoText(entry.blocks
    .filter((block): block is Extract<TranscriptBlock, { kind: 'text' }> => block.kind === 'text')
    .map((block) => block.text)
    .join('\n'));
  return text.length > 0 || attached.size > 0 ? { text, attached } : null;
}

/** The text of an echo as the record would show it: without the paths the record turned into attachments. */
function asRecorded(text: string, attached: ReadonlySet<string>): string {
  if (attached.size === 0) return text;
  return normalizeEchoText(takeAttachmentPaths(text, (span) => attached.has(`${span.folder}/${span.name}`)).text);
}

export function isEchoQuiet(echo: AcceptedEcho, now: number): boolean {
  return now - echo.acceptedAt >= ECHO_QUIET_MS;
}

/** Epoch ms when the next message still marked as sending loses the mark; null when none waits for it. */
export function nextEchoQuietAt(echoes: readonly AcceptedEcho[], now: number): number | null {
  let next: number | null = null;
  for (const echo of echoes) {
    const at = echo.acceptedAt + ECHO_QUIET_MS;
    if (at <= now) continue;
    if (next === null || at < next) next = at;
  }
  return next;
}

interface SentMessage extends Recorded {
  position: number;
  uuid: string;
}

/** The recorded message each ordinary send takes: the whole text, oldest echo first, each record once. */
function matchWholeMessages(echoes: readonly AcceptedEcho[], sent: readonly SentMessage[]): Map<AcceptedEcho, number> {
  const taken = new Map<AcceptedEcho, number>();
  let takenUpTo = -Infinity;
  for (const echo of echoes) {
    if (echo.addedToInput) continue;
    const from = Math.max(echo.afterOffset, takenUpTo);
    const target = normalizeEchoText(echo.text);
    const match = sent.find((message) => message.position >= from && message.text === asRecorded(target, message.attached));
    if (!match) continue;
    taken.set(echo, match.position);
    takenUpTo = match.position + 1;
  }
  return taken;
}

/**
 * Drops the echoes the record now has, one recorded message for each echo (oldest echo first), and the quiet ones that a
 * later message has overtaken. A recorded message taken by one echo says nothing about the echoes after it: they only look
 * past it, now and on the next call. Whole-text matches are given out first, so that an echo that may match by its end does
 * not take the record of a later message. `prepended` is how many older entries were put in front; `now` is the clock the quiet
 * mark is read at. `echoes` keeps its array identity when nothing changed.
 */
export interface EchoReconciliation {
  echoes: AcceptedEcho[];
  /** The exact accepted echo mapped to the UUID of the entry that took it. */
  mediaMatches: ReadonlyMap<string, string>;
}

export function reconcileEchoesWithMatches(
  echoes: AcceptedEcho[],
  entries: readonly TranscriptEntry[],
  prepended: number,
  now: number,
): EchoReconciliation {
  if (echoes.length === 0) return { echoes, mediaMatches: new Map() };

  const sent: SentMessage[] = [];
  entries.forEach((entry, index) => {
    const recorded = sentTextOf(entry);
    if (recorded !== null) sent.push({ position: index - prepended, uuid: entry.uuid, ...recorded });
  });

  const whole = matchWholeMessages(echoes, sent);
  const wholePositions = new Set(whole.values());
  // The echo of a whole match is gone on the next call: none that stays may still look at its record.
  const pastWhole = Math.max(-Infinity, ...[...wholePositions].map((position) => position + 1));
  const next: AcceptedEcho[] = [];
  const mediaMatches = new Map<string, string>();
  let changed = false;
  let takenUpTo = -Infinity;

  for (const echo of echoes) {
    const from = Math.max(echo.afterOffset, takenUpTo);
    const target = normalizeEchoText(echo.text);
    const position = echo.addedToInput
      ? sent.find((message) => message.position >= Math.max(from, echo.matchFrom ?? from) && !wholePositions.has(message.position) && message.text.endsWith(asRecorded(target, message.attached)))?.position
      : whole.get(echo);
    if (position !== undefined) {
      const matchedEntry = sent.find((message) => message.position === position);
      if (matchedEntry) mediaMatches.set(echo.localId, matchedEntry.uuid);
      takenUpTo = Math.max(takenUpTo, position + 1);
      changed = true;
      continue;
    }
    if (isEchoQuiet(echo, now) && sent.some((message) => message.position >= from)) {
      changed = true;
      continue;
    }
    const matchFrom = echo.addedToInput && pastWhole > (echo.matchFrom ?? from) ? pastWhole : echo.matchFrom;
    if (from === echo.afterOffset && matchFrom === echo.matchFrom) {
      next.push(echo);
      continue;
    }
    changed = true;
    next.push({ ...echo, afterOffset: from, matchFrom });
  }

  return { echoes: changed ? next : echoes, mediaMatches };
}

export function reconcileEchoes(
  echoes: AcceptedEcho[],
  entries: readonly TranscriptEntry[],
  prepended: number,
  now: number,
): AcceptedEcho[] {
  return reconcileEchoesWithMatches(echoes, entries, prepended, now).echoes;
}
