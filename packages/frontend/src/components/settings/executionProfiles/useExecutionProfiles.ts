import { useCallback, useEffect, useRef, useState } from 'react';
import { callApiWithStatus } from '../../../api/contractClient';
import { outcomeOf } from '../../../lib/requestOutcome';
import type { ExecutionProfile } from './profileDraft';

/** The profiles as the hub last gave them. `reload` resolves with null when it could not read them. */
export function useExecutionProfiles() {
  const [profiles, setProfiles] = useState<ExecutionProfile[] | null>(null);
  const [error, setError] = useState<string | null>(null);
  const latest = useRef(0);

  const reload = useCallback(async (): Promise<ExecutionProfile[] | null> => {
    const read = ++latest.current;
    const outcome = await outcomeOf<unknown>(callApiWithStatus('GET /api/execution-profiles'));
    const list = outcome.kind === 'ok' && Array.isArray(outcome.body) ? outcome.body as ExecutionProfile[] : null;
    // An older read must not take the place of a newer one.
    if (read === latest.current) {
      if (list) setProfiles(list);
      setError(list ? null : outcome.kind === 'ok' ? 'Invalid response' : outcome.reason);
    }
    return list;
  }, []);

  useEffect(() => { void reload(); }, [reload]);

  return { profiles, error, reload };
}
