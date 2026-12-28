import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { randomUuid } from '../../lib/uuid';
import type { ProvisionalMessage } from './SendingBubble';
import type { TranscriptEntry } from './transcriptTypes';
import { isEchoQuiet, nextEchoQuietAt, reconcileEchoes, type AcceptedEcho } from './windowEcho';

interface EchoState {
  identity: string;
  /** Bumped when the conversation changes or its feed is reset: a send accepted before that is dropped. */
  generation: number;
  echoes: AcceptedEcho[];
}

const NO_ECHOES: AcceptedEcho[] = [];

export interface WindowEchoes {
  /** Where the record ends now, without entries loaded older at the front: the position a message sent now matches from. */
  recordOffset: () => number;
  /** A message the pane accepted: shows it, already matched against the record's latest entries, until the record has it. */
  onAccepted: (text: string, afterOffset: number) => void;
  provisional: readonly ProvisionalMessage[];
  /** Drops every echo (a reload or retry of the conversation, or another conversation). */
  reset: () => void;
}

interface Options {
  entries: TranscriptEntry[];
  prepended: number;
  /** Names the conversation the echoes belong to; a send accepted in another conversation is dropped. */
  conversationKey: string;
  /** False where the conversation cannot be typed in (a subagent's view): no echo is shown or kept. */
  enabled: boolean;
  readNow: () => Promise<boolean>;
}

/** Messages accepted by the terminal pane and not yet in the record of this conversation (in memory, per conversation). */
export function useWindowEchoes({ entries, prepended, conversationKey, enabled, readNow }: Options): WindowEchoes {
  const identity = enabled ? conversationKey : `${conversationKey}\u0000disabled`;
  const entriesRef = useRef(entries);
  entriesRef.current = entries;
  const prependedRef = useRef(prepended);
  prependedRef.current = prepended;
  const keyRef = useRef(conversationKey);
  keyRef.current = conversationKey;
  const enabledRef = useRef(enabled);
  enabledRef.current = enabled;
  const readNowRef = useRef(readNow);
  readNowRef.current = readNow;
  const mountedRef = useRef(true);
  useEffect(() => {
    mountedRef.current = true;
    return () => { mountedRef.current = false; };
  }, []);

  const [stored, setStored] = useState<EchoState>(() => ({ identity, generation: 0, echoes: NO_ECHOES }));
  if (stored.identity !== identity) setStored({ identity, generation: stored.generation + 1, echoes: NO_ECHOES });
  const active = stored.identity === identity;
  const echoes = active ? stored.echoes : NO_ECHOES;
  const generation = active ? stored.generation : stored.generation + 1;
  const generationRef = useRef(generation);
  generationRef.current = generation;
  const [now, setNow] = useState(() => Date.now());
  // An echo the record already has is hidden even before the effect stores its removal: a poll and the acceptance
  // answer can be applied in one render.
  const visible = reconcileEchoes(echoes, entries, prepended, now);

  useLayoutEffect(() => {
    setStored((current) => {
      if (current.identity !== identity) return current;
      const next = reconcileEchoes(current.echoes, entries, prepended, now);
      return next === current.echoes ? current : { identity: current.identity, generation: current.generation, echoes: next };
    });
  }, [entries, prepended, now, identity]);

  const nextQuietAt = nextEchoQuietAt(visible, now);
  useEffect(() => {
    if (nextQuietAt === null) return undefined;
    // At least the due time: a clock set back while waiting would leave `now` short of it, and nothing would wake it again.
    const timer = setTimeout(() => setNow(Math.max(Date.now(), nextQuietAt)), Math.max(0, nextQuietAt - Date.now()));
    return () => clearTimeout(timer);
  }, [nextQuietAt]);

  const reset = useCallback(() => {
    setStored((current) => ({ identity: current.identity, generation: current.generation + 1, echoes: NO_ECHOES }));
  }, []);

  const recordOffset = (): number => entriesRef.current.length - prependedRef.current;

  const onAccepted = (text: string, afterOffset: number): void => {
    if (!mountedRef.current || !enabledRef.current || keyRef.current !== conversationKey || generationRef.current !== generation) return;
    const acceptedAt = Date.now();
    const echo: AcceptedEcho = { localId: randomUuid(), text, afterOffset, acceptedAt };
    setStored((current) => {
      if (current.identity !== identity || current.generation !== generation) return current;
      // The record may already have it (read before this answer arrived): match now, so a bubble is never drawn twice.
      const next = reconcileEchoes([...current.echoes, echo], entriesRef.current, prependedRef.current, acceptedAt);
      return { identity: current.identity, generation: current.generation, echoes: next };
    });
    setNow(acceptedAt);
    void readNowRef.current();
  };

  const provisional: ProvisionalMessage[] = visible.map((echo) => ({
    key: echo.localId,
    text: echo.text,
    quiet: isEchoQuiet(echo, now),
  }));

  return { recordOffset, onAccepted, provisional, reset };
}
