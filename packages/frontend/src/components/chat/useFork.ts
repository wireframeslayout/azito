import { useRef, useState } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import { randomUuid } from '../../lib/uuid';
import { refusalOf, type SessionRefusal } from './sessionErrors';
import type { ChatSession } from './sessionTypes';

/** The reply being forked from. `requestId` is made once: however often it is sent, one conversation is made. */
export interface ForkTarget {
  entryUuid: string;
  requestId: string;
  /** The name asked for with `/fork`; the dialog proposes one otherwise. */
  name: string;
}

export type ForkOutcome = { session: ChatSession } | { refusal: SessionRefusal };

export function useFork(sessionId: number) {
  const [target, setTarget] = useState<ForkTarget | null>(null);
  const [sending, setSending] = useState(false);
  // Set at once, unlike `sending`: a second press before the next render sends nothing.
  const inFlight = useRef(false);

  /** Null when one is already on its way. */
  const submit = async (input: { title?: string; cwd?: string }): Promise<ForkOutcome | null> => {
    if (!target || inFlight.current) return null;
    inFlight.current = true;
    setSending(true);
    try {
      const { status, body } = await callApiWithStatus('POST /api/sessions/:id/forks', {
        params: { id: String(sessionId) }, body: { entryUuid: target.entryUuid, requestId: target.requestId, ...input },
      });
      return status === 201 ? { session: body as ChatSession } : { refusal: refusalOf(body) ?? { error: `HTTP ${status}` } };
    } catch (err) {
      return { refusal: { error: err instanceof Error ? err.message : String(err) } };
    } finally {
      inFlight.current = false;
      setSending(false);
    }
  };

  return {
    target,
    sending,
    open: (entryUuid: string, name = '') => setTarget({ entryUuid, name, requestId: randomUuid() }),
    close: () => setTarget(null),
    submit,
  };
}
