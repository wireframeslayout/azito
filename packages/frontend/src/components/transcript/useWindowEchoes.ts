import { useCallback, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { randomUuid } from '../../lib/uuid';
import type { ProvisionalMessage } from './SendingBubble';
import type { TranscriptEntry } from './transcriptTypes';
import { isEchoQuiet, nextEchoQuietAt, reconcileEchoes, type AcceptedEcho } from './windowEcho';

interface EchoState {
  identity: string;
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

  const [stored, setStored] = useState<EchoState>(() => ({ identity, echoes: NO_ECHOES }));
  if (stored.identity !== identity) setStored({ identity, echoes: NO_ECHOES });
  const echoes = stored.identity === identity ? stored.echoes : NO_ECHOES;
  const [now, setNow] = useState(() => Date.now());

  useLayoutEffect(() => {
    setStored((current) => {
      if (current.identity !== identity) return current;
      const next = reconcileEchoes(current.echoes, entries, prepended, now);
      return next === current.echoes ? current : { identity: current.identity, echoes: next };
    });
  }, [entries, prepended, now, identity]);

  const nextQuietAt = nextEchoQuietAt(echoes, now);
  useEffect(() => {
    if (nextQuietAt === null) return undefined;
    const timer = setTimeout(() => setNow(Date.now()), Math.max(0, nextQuietAt - Date.now()));
    return () => clearTimeout(timer);
  }, [nextQuietAt]);

  const reset = useCallback(() => {
    setStored((current) => (current.echoes.length === 0 ? current : { identity: current.identity, echoes: NO_ECHOES }));
  }, []);

  const recordOffset = (): number => entriesRef.current.length - prependedRef.current;

  const onAccepted = (text: string, afterOffset: number): void => {
    if (!mountedRef.current || !enabledRef.current || keyRef.current !== conversationKey) return;
    const acceptedAt = Date.now();
    const echo: AcceptedEcho = { localId: randomUuid(), text, afterOffset, acceptedAt };
    setStored((current) => {
      if (current.identity !== identity) return current;
      // The record may already have it (read before this answer arrived): match now, so a bubble is never drawn twice.
      const next = reconcileEchoes([...current.echoes, echo], entriesRef.current, prependedRef.current, acceptedAt);
      return { identity: current.identity, echoes: next };
    });
    setNow(acceptedAt);
    void readNowRef.current();
  };

  const provisional: ProvisionalMessage[] = echoes.map((echo) => ({
    key: echo.localId,
    text: echo.text,
    quiet: isEchoQuiet(echo, now),
  }));

  return { recordOffset, onAccepted, provisional, reset };
}
