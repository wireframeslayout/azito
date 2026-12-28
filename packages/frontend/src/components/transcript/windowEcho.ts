import { stripReferenceBlock } from '@azito/shared';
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
}

export function normalizeEchoText(text: string): string {
  return stripReferenceBlock(text.replace(/\r\n?/g, '\n')).trim();
}

/** What the user typed to make this entry: a message, or a local command the agent records as its own kind of entry. */
function sentTextOf(entry: TranscriptEntry): string | null {
  if (entry.type === 'command') return entry.commandName ? normalizeEchoText(entry.commandName) : null;
  if (entry.type !== 'user') return null;
  const text = normalizeEchoText(entry.blocks
    .filter((block): block is Extract<TranscriptBlock, { kind: 'text' }> => block.kind === 'text')
    .map((block) => block.text)
    .join('\n'));
  return text.length > 0 ? text : null;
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

/**
 * Drops the echoes the record now has, one recorded message for each echo (oldest echo first), and the quiet ones that a
 * later message has overtaken. A recorded message taken by one echo says nothing about the echoes after it: they only look
 * past it, now and on the next call. `prepended` is how many older entries were put in front; `now` is the clock the quiet
 * mark is read at. Returns the same array when nothing changed.
 */
export function reconcileEchoes(
  echoes: AcceptedEcho[],
  entries: readonly TranscriptEntry[],
  prepended: number,
  now: number,
): AcceptedEcho[] {
  if (echoes.length === 0) return echoes;

  const sent: { position: number; text: string }[] = [];
  entries.forEach((entry, index) => {
    const text = sentTextOf(entry);
    if (text !== null) sent.push({ position: index - prepended, text });
  });

  const next: AcceptedEcho[] = [];
  let changed = false;
  let takenUpTo = -Infinity;

  for (const echo of echoes) {
    const from = Math.max(echo.afterOffset, takenUpTo);
    const target = normalizeEchoText(echo.text);
    const match = sent.find((message) => message.position >= from
      && (echo.addedToInput ? message.text.endsWith(target) : message.text === target));
    if (match) {
      takenUpTo = match.position + 1;
      changed = true;
      continue;
    }
    if (isEchoQuiet(echo, now) && sent.some((message) => message.position >= from)) {
      changed = true;
      continue;
    }
    if (from === echo.afterOffset) {
      next.push(echo);
      continue;
    }
    changed = true;
    next.push({ ...echo, afterOffset: from });
  }

  return changed ? next : echoes;
}
