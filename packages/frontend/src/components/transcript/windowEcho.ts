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
}

export function normalizeEchoText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

function userTextOf(entry: TranscriptEntry): string | null {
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
 * Drops the echoes the record now has, one recorded user message for each echo (oldest echo first), and the quiet ones
 * that a later user message has overtaken. `prepended` is how many older entries were put in front; `now` is the clock
 * the quiet mark is read at. Returns the same array when nothing changed.
 */
export function reconcileEchoes(
  echoes: AcceptedEcho[],
  entries: readonly TranscriptEntry[],
  prepended: number,
  now: number,
): AcceptedEcho[] {
  if (echoes.length === 0) return echoes;

  const users: { logical: number; text: string }[] = [];
  for (let i = 0; i < entries.length; i++) {
    const text = userTextOf(entries[i]);
    if (text !== null) users.push({ logical: i - prepended, text });
  }

  const next: AcceptedEcho[] = [];
  let changed = false;
  // Positions already matched in this pass; later echoes are moved past them so a matched entry is never used twice
  // (and running this again on the state it returned changes nothing).
  let consumedFloor = -1;
  const used = new Set<number>();

  for (const echo of echoes) {
    if (isEchoQuiet(echo, now)) {
      if (users.some((user) => user.logical >= echo.afterOffset)) {
        changed = true;
        continue;
      }
      next.push(echo);
      continue;
    }
    const offset = Math.max(echo.afterOffset, consumedFloor);
    const target = normalizeEchoText(echo.text);
    const match = target.length === 0 || users.length === 0
      ? -1
      : users.findIndex((user, index) => !used.has(index) && user.logical >= offset && user.text === target);
    if (match === -1) {
      if (offset !== echo.afterOffset) changed = true;
      next.push(offset === echo.afterOffset ? echo : { ...echo, afterOffset: offset });
      continue;
    }
    used.add(match);
    consumedFloor = Math.max(consumedFloor, users[match].logical + 1);
    changed = true;
  }

  return changed ? next : echoes;
}
