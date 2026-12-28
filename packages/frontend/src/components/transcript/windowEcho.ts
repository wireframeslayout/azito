import type { TranscriptBlock, TranscriptEntry } from './transcriptTypes';
import type { RecordedEntry } from './useTranscriptFeed';

/** How long a sent message may stay out of the record before its sending mark is dropped (a conversation may not log it). */
export const ECHO_QUIET_MS = 30_000;

/**
 * When the conversation was not known at send time, only recorded entries this much older than the send are left out:
 * the browser's clock and the conversation host's clock are not compared without room for their difference.
 */
export const ECHO_CLOCK_SLACK_MS = 5 * 60_000;

/** `queued` waits in the window's sending column; the others have reached (or are on their way to) `window-input`. */
export type EchoState = 'queued' | 'sending' | 'sent' | 'unknown';

/** A message typed into a window, shown before the record has it. Kept in memory only: the window-input API is not idempotent. */
export interface WindowEcho {
  /** Id shown as the bubble's key; never sent anywhere. */
  localId: string;
  text: string;
  /**
   * IDs of the recorded entries known when sending began (and from the read made just before it). Null while the
   * conversation is not known yet (matched by time later, with `ECHO_CLOCK_SLACK_MS` of room). Not used while queued.
   */
  knownBefore: ReadonlySet<string> | null;
  state: EchoState;
  /** Epoch ms when sending began. */
  startedAt: number;
  /** Epoch ms when the server accepted the text; null until then. */
  sentAt: number | null;
  /** Accepted a while ago and still not in the record: no sending mark. */
  quiet: boolean;
}

export function normalizeEchoText(text: string): string {
  return text.replace(/\r\n?/g, '\n').trim();
}

function textOfEntry(entry: TranscriptEntry): string {
  return entry.blocks
    .filter((block): block is Extract<TranscriptBlock, { kind: 'text' }> => block.kind === 'text')
    .map((block) => block.text)
    .join('\n');
}

/** The text a recorded entry is matched under: a user message, or a local slash command with its name. */
function matchTextOfEntry(entry: TranscriptEntry): string | null {
  if (entry.type === 'user') {
    const text = normalizeEchoText(textOfEntry(entry));
    return text.length > 0 ? text : null;
  }
  if (entry.type === 'command' && entry.commandName) {
    const text = normalizeEchoText(entry.commandName);
    return text.length > 0 ? text : null;
  }
  return null;
}

/** Whether a recorded entry came after an echo was sent: an entry unknown before sending, or one not too old by the clock. */
function followsEcho(echo: WindowEcho, recorded: RecordedEntry): boolean {
  if (echo.knownBefore !== null) return !echo.knownBefore.has(recorded.key);
  if (!recorded.entry.timestamp) return true;
  const time = Date.parse(recorded.entry.timestamp);
  if (Number.isNaN(time)) return true;
  return time > echo.startedAt - ECHO_CLOCK_SLACK_MS;
}

/** A message waiting in the window's sending column. It is not matched against the record until sending begins. */
export function queuedEcho(localId: string, text: string, now: number): WindowEcho {
  return { localId, text, knownBefore: null, state: 'queued', startedAt: now, sentAt: null, quiet: false };
}

/** Moves a queued bubble to sending and fixes the IDs known at that moment. */
export function startEcho(
  echoes: readonly WindowEcho[],
  localId: string,
  knownBefore: ReadonlySet<string> | null,
  now: number,
): WindowEcho[] {
  let changed = false;
  const next = echoes.map((echo) => {
    if (echo.localId !== localId || echo.state !== 'queued') return echo;
    changed = true;
    return { ...echo, state: 'sending' as const, knownBefore: knownBefore === null ? null : new Set(knownBefore), startedAt: now };
  });
  return changed ? next : [...echoes];
}

export function acceptEcho(echoes: readonly WindowEcho[], localId: string, now: number): WindowEcho[] {
  let changed = false;
  const next = echoes.map((echo) => {
    if (echo.localId !== localId || echo.state !== 'sending') return echo;
    changed = true;
    return { ...echo, state: 'sent' as const, sentAt: now };
  });
  return changed ? next : [...echoes];
}

/**
 * Adds recorded IDs learned before the request went out (a read that finished in time). A null set becomes the read's
 * IDs: the conversation is known from now on, and entries in this read came before the send.
 */
export function addKnownToEcho(echoes: readonly WindowEcho[], localId: string, keys: ReadonlySet<string>): readonly WindowEcho[] {
  let changed = false;
  const next = echoes.map((echo) => {
    if (echo.localId !== localId || echo.state !== 'sending') return echo;
    if (echo.knownBefore === null) {
      changed = true;
      return { ...echo, knownBefore: new Set(keys) };
    }
    const missing = [...keys].some((key) => !echo.knownBefore!.has(key));
    if (!missing) return echo;
    changed = true;
    return { ...echo, knownBefore: new Set([...echo.knownBefore, ...keys]) };
  });
  return changed ? next : echoes;
}

export function markEchoUnknown(echoes: readonly WindowEcho[], localId: string): WindowEcho[] {
  return echoes.map((echo) => (echo.localId === localId && echo.state === 'sending' ? { ...echo, state: 'unknown' as const, quiet: false } : echo));
}

/** Quiet means: accepted, and `ECHO_QUIET_MS` has passed without it appearing in the record. */
export function quietEchoes(echoes: readonly WindowEcho[], now: number): readonly WindowEcho[] {
  let changed = false;
  const next = echoes.map((echo) => {
    if (echo.state !== 'sent' || echo.quiet || echo.sentAt === null || now - echo.sentAt < ECHO_QUIET_MS) return echo;
    changed = true;
    return { ...echo, quiet: true };
  });
  return changed ? next : echoes;
}

/** When the next accepted echo becomes quiet, or null when none is waiting. */
export function nextEchoQuietAt(echoes: readonly WindowEcho[]): number | null {
  const times = echoes
    .filter((echo) => echo.state === 'sent' && !echo.quiet && echo.sentAt !== null)
    .map((echo) => echo.sentAt! + ECHO_QUIET_MS);
  return times.length > 0 ? Math.min(...times) : null;
}

/**
 * Another conversation: sent and unknown bubbles go with it. What is still queued or sending goes to the same window,
 * so it stays; a sending bubble loses the previous conversation's known IDs and is matched by time instead.
 */
export function withoutConversationEchoes(echoes: readonly WindowEcho[]): readonly WindowEcho[] {
  let changed = false;
  const next: WindowEcho[] = [];
  for (const echo of echoes) {
    if (echo.state === 'queued') {
      next.push(echo);
    } else if (echo.state === 'sending') {
      if (echo.knownBefore !== null) {
        changed = true;
        next.push({ ...echo, knownBefore: null });
      } else {
        next.push(echo);
      }
    } else {
      changed = true;
    }
  }
  return changed ? next : echoes;
}

export interface ReconcileResult {
  echoes: readonly WindowEcho[];
  handled: ReadonlySet<string>;
}

/**
 * Replaces echoes with what the record now has. A recorded user message or local command matches the oldest echo with the
 * same text that was sent before that entry was known (one for one); the echo is removed and the recorded entry shown
 * instead. Only echoes whose sending began (`sending` / `sent` / `unknown`) take part; a queued one is left alone. A
 * quiet echo is dropped when a newer recorded user message arrives. The matching is pure so the rules can be tested
 * apart from the view.
 */
export function reconcileEchoes(
  echoes: readonly WindowEcho[],
  handled: ReadonlySet<string>,
  recorded: readonly RecordedEntry[],
  now: number,
): ReconcileResult {
  const fresh = recorded.filter((item) => !handled.has(item.key));
  if (fresh.length === 0) {
    return { echoes: quietEchoes(echoes, now), handled };
  }
  const nextHandled = new Set(handled);
  for (const item of fresh) nextHandled.add(item.key);
  let remaining: readonly WindowEcho[] = echoes;
  const arrivedUsers: RecordedEntry[] = [];
  for (const item of fresh) {
    const wanted = matchTextOfEntry(item.entry);
    if (wanted === null) continue;
    if (item.entry.type === 'user') arrivedUsers.push(item);
    const index = remaining.findIndex((echo) => echo.state !== 'queued' && normalizeEchoText(echo.text) === wanted && followsEcho(echo, item));
    if (index >= 0) {
      const copy = [...remaining];
      copy.splice(index, 1);
      remaining = copy;
    }
  }
  if (arrivedUsers.length > 0) {
    const kept = remaining.filter((echo) => !(echo.quiet && arrivedUsers.some((item) => followsEcho(echo, item))));
    if (kept.length !== remaining.length) remaining = kept;
  }
  remaining = quietEchoes(remaining, now);
  return { echoes: remaining, handled: nextHandled };
}
