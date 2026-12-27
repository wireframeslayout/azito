import { useCallback, useEffect, useMemo, useState } from 'react';
import { randomUuid } from '../../lib/uuid';
import type { TranscriptBlock, TranscriptEntry } from './transcriptTypes';
import type { RecordedEntry } from './useTranscriptFeed';

/** How long a sent message may stay out of the record before its sending mark is dropped (a conversation may not log it). */
export const ECHO_QUIET_MS = 30_000;

export type EchoState = 'sending' | 'sent' | 'unknown';

/** A message typed into a window, shown before the record has it. Kept in memory only: the window-input API is not idempotent. */
export interface WindowEcho {
  /** Id shown as the bubble's key; never sent anywhere. */
  localId: string;
  text: string;
  /** The record position just before sending. Null while the conversation is not known yet (matches by time later). */
  afterOffset: number | null;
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

/** Whether a recorded user entry came after an echo was sent. A read beginning at the send position (`>=`) may hold it. */
function followsEcho(echo: WindowEcho, recorded: RecordedEntry): boolean {
  if (echo.afterOffset !== null) return recorded.batchStart >= echo.afterOffset;
  if (!recorded.entry.timestamp) return false;
  const time = Date.parse(recorded.entry.timestamp);
  return !Number.isNaN(time) && time >= echo.startedAt;
}

export function newEcho(localId: string, text: string, afterOffset: number | null, now: number): WindowEcho {
  return { localId, text, afterOffset, state: 'sending', startedAt: now, sentAt: null, quiet: false };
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

export function refuseEcho(echoes: readonly WindowEcho[], localId: string): WindowEcho[] {
  return echoes.filter((echo) => echo.localId !== localId);
}

export function markEchoUnknown(echoes: readonly WindowEcho[], localId: string): WindowEcho[] {
  return echoes.map((echo) => (echo.localId === localId ? { ...echo, state: 'unknown' as const, quiet: false } : echo));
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

export interface ReconcileResult {
  echoes: readonly WindowEcho[];
  handled: ReadonlySet<string>;
}

/**
 * Replaces echoes with what the record now has. A recorded user message matches the oldest echo with the same text
 * whose send position the message follows (one for one); the echo is removed and the recorded entry shown instead.
 * `unknown` echoes are matched the same way. A quiet echo is dropped when a newer recorded user message arrives.
 * The matching is pure so the rules can be tested apart from the view.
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
  let remaining: WindowEcho[] = [...echoes];
  const arrived: RecordedEntry[] = [];
  for (const item of fresh) {
    if (item.entry.type !== 'user') continue;
    arrived.push(item);
    const wanted = normalizeEchoText(textOfEntry(item.entry));
    const index = remaining.findIndex((echo) => normalizeEchoText(echo.text) === wanted && followsEcho(echo, item));
    if (index >= 0) {
      remaining.splice(index, 1);
      continue;
    }
  }
  if (arrived.length > 0) {
    remaining = remaining.filter((echo) => !(echo.quiet && arrived.some((item) => followsEcho(echo, item))));
  }
  remaining = [...quietEchoes(remaining, now)];
  return { echoes: remaining, handled: nextHandled };
}

export interface WindowEchoController {
  echoes: readonly WindowEcho[];
  begin: (text: string, afterOffset: number | null, now?: number) => string;
  accepted: (localId: string, now?: number) => void;
  refused: (localId: string) => void;
  unknown: (localId: string) => void;
  reconcile: (recorded: readonly RecordedEntry[], now?: number) => void;
  clear: () => void;
}

interface EchoStore {
  resetKey: string;
  echoes: readonly WindowEcho[];
  handled: ReadonlySet<string>;
}

const emptyStore = (resetKey: string): EchoStore => ({ resetKey, echoes: [] as readonly WindowEcho[], handled: new Set<string>() });

/**
 * Holds the echoes of one conversation. Another conversation (a new `resetKey`) drops them all.
 * Not persisted: a reload after sending cannot know whether the window got the text, so it shows only the record.
 */
export function useWindowEcho(resetKey: string): WindowEchoController {
  const [store, setStore] = useState<EchoStore>(() => emptyStore(resetKey));
  let current = store;
  if (store.resetKey !== resetKey) {
    current = emptyStore(resetKey);
    setStore(current);
  }
  const echoes = current.echoes;

  const update = useCallback((change: (echoes: readonly WindowEcho[]) => readonly WindowEcho[]) => {
    setStore((prev) => {
      // A callback of an earlier conversation (a response that came after the switch) changes nothing here.
      if (prev.resetKey !== resetKey) return prev;
      const next = change(prev.echoes);
      return next === prev.echoes ? prev : { ...prev, echoes: next };
    });
  }, [resetKey]);

  useEffect(() => {
    const at = nextEchoQuietAt(echoes);
    if (at === null) return;
    const delay = Math.max(0, at - Date.now()) + 1;
    const timer = setTimeout(() => update((list) => quietEchoes(list, Date.now())), delay);
    return () => clearTimeout(timer);
  }, [echoes, update]);

  const begin = useCallback((text: string, afterOffset: number | null, now = Date.now()): string => {
    const localId = randomUuid();
    update((list) => [...list, newEcho(localId, text, afterOffset, now)]);
    return localId;
  }, [update]);

  const accepted = useCallback((localId: string, now = Date.now()) => {
    update((list) => acceptEcho(list, localId, now));
  }, [update]);

  const refused = useCallback((localId: string) => {
    update((list) => refuseEcho(list, localId));
  }, [update]);

  const unknown = useCallback((localId: string) => {
    update((list) => markEchoUnknown(list, localId));
  }, [update]);

  const reconcile = useCallback((recorded: readonly RecordedEntry[], now = Date.now()) => {
    setStore((prev) => {
      if (prev.resetKey !== resetKey) return prev;
      const result = reconcileEchoes(prev.echoes, prev.handled, recorded, now);
      if (result.echoes === prev.echoes && result.handled === prev.handled) return prev;
      return { resetKey, echoes: result.echoes, handled: result.handled };
    });
  }, [resetKey]);

  const clear = useCallback(() => setStore((prev) => (prev.resetKey === resetKey ? emptyStore(resetKey) : prev)), [resetKey]);

  return useMemo(() => ({
    echoes,
    begin,
    accepted,
    refused,
    unknown,
    reconcile,
    clear,
  }), [echoes, begin, accepted, refused, unknown, reconcile, clear]);
}
