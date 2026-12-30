import { useEffect, useState } from 'react';
import type { SessionRefusal } from './sessionErrors';

/**
 * The sends under way, by the key of the draft they send: they go on when their form is gone, and a form opened for the
 * same draft meanwhile must not send it a second time.
 */
const underWay = new Map<string, Promise<SessionRefusal | null>>();
/** The forms that are up, by draft: with none, a failure has nobody to read it. */
const formsUp = new Map<string, number>();

const isFormUp = (draftKey: string): boolean => (formsUp.get(draftKey) ?? 0) > 0;

/** Whether the draft is in a form's hands: one is up for it, or its send is still under way. */
export const isDraftInUse = (draftKey: string): boolean => isFormUp(draftKey) || underWay.has(draftKey);

/** `unheard`: told why it failed when no form is up for the draft. */
export function trackSend(draftKey: string, sending: Promise<SessionRefusal | null>, unheard: (failed: SessionRefusal) => void): void {
  underWay.set(draftKey, sending);
  void sending.then((failed) => {
    if (underWay.get(draftKey) === sending) underWay.delete(draftKey);
    if (failed && !isFormUp(draftKey)) unheard(failed);
  });
}

/** For a form: waits out a send that was under way when it came up, and then says why it failed, if it did. */
export function useEarlierSend(draftKey: string): { waiting: boolean; failed: SessionRefusal | null } {
  const [earlier] = useState(() => underWay.get(draftKey));
  const [outcome, setOutcome] = useState<{ failed: SessionRefusal | null } | null>(null);
  useEffect(() => {
    let gone = false;
    void earlier?.then((failed) => { if (!gone) setOutcome({ failed }); });
    return () => { gone = true; };
  }, [earlier]);
  useEffect(() => {
    formsUp.set(draftKey, (formsUp.get(draftKey) ?? 0) + 1);
    return () => { formsUp.set(draftKey, formsUp.get(draftKey)! - 1); };
  }, [draftKey]);
  return { waiting: earlier !== undefined && !outcome, failed: outcome?.failed ?? null };
}
