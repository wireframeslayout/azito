import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { randomUuid } from '../../lib/uuid';
import type { ProvisionalMessage } from './SendingBubble';
import type { TranscriptEntry } from './transcriptTypes';
import { isEchoQuiet, nextEchoQuietAt, reconcileEchoesWithMatches, type AcceptedEcho } from './windowEcho';

interface EchoState {
  conversationKey: string;
  /** Bumped when the conversation changes or its feed is reset: a send accepted before that is dropped. */
  generation: number;
  echoes: AcceptedEcho[];
  mediaMatches: ReadonlyMap<string, string>;
}

const NO_ECHOES: AcceptedEcho[] = [];
const NO_MEDIA_MATCHES: ReadonlyMap<string, string> = new Map();

export interface WindowEchoes {
  /** Where the record ends now, without entries loaded older at the front: the position a message sent now matches from. */
  recordOffset: () => number;
  /** A message the pane accepted: shows it, already matched against the record's latest entries, until the record has it. */
  onAccepted: (text: string, afterOffset: number, addedToInput: boolean) => void;
  provisional: readonly ProvisionalMessage[];
  /** Maps each terminal echo ID to the UUID of the exact recorded entry that replaced it. */
  mediaMatches: ReadonlyMap<string, string>;
  /** Drops every echo (a reload or retry of the conversation, or another conversation). */
  reset: () => void;
}

interface Options {
  entries: TranscriptEntry[];
  prepended: number;
  /** Names the conversation the echoes belong to; a send accepted in another conversation is dropped. */
  conversationKey: string;
  readNow: () => Promise<boolean>;
}

/** Messages accepted by the terminal pane and not yet in the record of this conversation (in memory, per conversation). */
export function useWindowEchoes({ entries, prepended, conversationKey, readNow }: Options): WindowEchoes {
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const prependedRef = useRef(prepended);
  prependedRef.current = prepended;
  const keyRef = useRef(conversationKey);
  keyRef.current = conversationKey;
  const readNowRef = useRef(readNow);
  readNowRef.current = readNow;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const [stored, setStored] = useState<EchoState>(() => ({ conversationKey, generation: 0, echoes: NO_ECHOES, mediaMatches: NO_MEDIA_MATCHES }));
  if (stored.conversationKey !== conversationKey) setStored({ conversationKey, generation: stored.generation + 1, echoes: NO_ECHOES, mediaMatches: NO_MEDIA_MATCHES });
  const active = stored.conversationKey === conversationKey;
  const echoes = active ? stored.echoes : NO_ECHOES;
  const generation = active ? stored.generation : stored.generation + 1;
  const generationRef = useRef(generation);
  generationRef.current = generation;
  const [now, setNow] = useState(() => Date.now());
  // An echo the record already has is hidden even before the effect stores its removal: a poll and the acceptance
  // answer can be applied in one render.
  const reconciled = reconcileEchoesWithMatches(echoes, entries, prepended, now);
  const visible = reconciled.echoes;
  const mediaMatches = active && reconciled.mediaMatches.size > 0
    ? new Map(reconciled.mediaMatches)
    : active ? stored.mediaMatches : NO_MEDIA_MATCHES;

  useLayoutEffect(() => {
    setStored((current) => {
      if (current.conversationKey !== conversationKey) return current;
      const result = reconcileEchoesWithMatches(current.echoes, entries, prepended, now);
      const matches = result.mediaMatches.size > 0 ? new Map(result.mediaMatches) : current.mediaMatches;
      return result.echoes === current.echoes && matches === current.mediaMatches ? current
        : { conversationKey: current.conversationKey, generation: current.generation, echoes: result.echoes, mediaMatches: matches };
    });
  }, [entries, prepended, now, conversationKey]);

  const nextQuietAt = nextEchoQuietAt(visible, now);
  useEffect(() => {
    if (nextQuietAt === null) return undefined;
    // At least the due time: a clock set back while waiting would leave `now` short of it, and nothing would wake it again.
    const timer = setTimeout(() => setNow(Math.max(Date.now(), nextQuietAt)), Math.max(0, nextQuietAt - Date.now()));
    return () => clearTimeout(timer);
  }, [nextQuietAt]);

  const reset = useCallback(() => {
    setStored((current) => ({ conversationKey: current.conversationKey, generation: current.generation + 1, echoes: NO_ECHOES, mediaMatches: NO_MEDIA_MATCHES }));
  }, []);

  const recordOffset = (): number => entriesRef.current.length - prependedRef.current;

  const onAccepted = (text: string, afterOffset: number, addedToInput: boolean): void => {
    if (!mountedRef.current || keyRef.current !== conversationKey || generationRef.current !== generation) return;
    const acceptedAt = Date.now();
    const echo: AcceptedEcho = { localId: randomUuid(), text, afterOffset, acceptedAt, addedToInput };
    setStored((current) => {
      if (current.conversationKey !== conversationKey || current.generation !== generation) return current;
      // The record may already have it (read before this answer arrived): match now, so a bubble is never drawn twice.
      const result = reconcileEchoesWithMatches([...current.echoes, echo], entriesRef.current, prependedRef.current, acceptedAt);
      const matches = result.mediaMatches.size > 0 ? new Map(result.mediaMatches) : current.mediaMatches;
      return { conversationKey: current.conversationKey, generation: current.generation, echoes: result.echoes, mediaMatches: matches };
    });
    setNow(acceptedAt);
    void readNowRef.current();
  };

  const provisional: ProvisionalMessage[] = visible.map((echo) => ({
    key: echo.localId,
    text: echo.text,
    quiet: isEchoQuiet(echo, now),
    terminalEcho: true,
  }));

  return { recordOffset, onAccepted, provisional, mediaMatches, reset };
}
