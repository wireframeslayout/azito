import { useEffect, useRef, useState, useSyncExternalStore } from 'react';
import { forgetListed, outgoingOf, subscribeOutbox } from '../../lib/chatOutbox';
import type { TranscriptEntry } from '../transcript/transcriptTypes';
import { headTurn, heldOf, isRecorded, nextQuiet, pendingMessages, type Held, type Pending } from './pendingMessages';
import type { SessionDetail } from './sessionTypes';

/**
 * The messages to show that the record of the conversation does not have yet. A message stays until it is there: also when its
 * turn has ended and the record has not been read since.
 */
export function usePendingMessages(sessionId: number, turns: SessionDetail['turns'], recorded: readonly TranscriptEntry[], readNow: () => Promise<boolean>): Pending {
  const outgoing = useSyncExternalStore(
    (listener) => subscribeOutbox(sessionId, listener),
    () => outgoingOf(sessionId),
  );
  const held = useRef(new Map<string, Held>());
  const [, setDropped] = useState(0);

  const head = headTurn(turns);
  if (head && !held.current.has(head.commandId)) held.current.set(head.commandId, heldOf(head));
  for (const message of held.current.values()) if (isRecorded(recorded, message)) held.current.delete(message.commandId);

  const going = new Set(turns.filter((turn) => turn.state === 'accepted' || turn.state === 'running').map((turn) => turn.commandId));
  const ended = [...held.current.keys()].filter((commandId) => !going.has(commandId)).join(',');
  // Also what is only in the record (sent by another tab, long ago) is not waited for.
  useEffect(() => {
    forgetListed(sessionId, new Set(outgoing.filter((item) => isRecorded(recorded, { commandId: item.id })).map((item) => item.id)));
  }, [sessionId, recorded, outgoing]);
  useEffect(() => {
    if (!ended) return;
    let stopped = false;
    const settle = () => void readNow().then((read) => {
      if (stopped) return;
      // Read since it ended: what the record has not got by now, it will not get.
      if (!read) { retry = setTimeout(settle, RETRY_MS); return; }
      for (const commandId of ended.split(',')) held.current.delete(commandId);
      setDropped((count) => count + 1);
    });
    let retry: ReturnType<typeof setTimeout> | undefined;
    settle();
    return () => { stopped = true; clearTimeout(retry); };
  }, [ended, readNow]);

  // Nothing else may draw the view again when a message stops being said to be on its way.
  const [clock, setClock] = useState(0);
  useEffect(() => {
    const wait = nextQuiet(outgoing, Date.now());
    if (wait === null) return;
    const timer = setTimeout(() => setClock((count) => count + 1), wait);
    return () => clearTimeout(timer);
  }, [outgoing, clock]);

  return pendingMessages(recorded, [...held.current.values()], turns, outgoing, Date.now());
}

const RETRY_MS = 1000;
