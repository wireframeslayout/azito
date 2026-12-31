import { useEffect, useState } from 'react';
import type { AutomationTrigger } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';

export type NextRuns = { kind: 'waiting' } | { kind: 'times'; times: string[] } | { kind: 'failed' };

/** Lets a time be typed before it is asked about. */
const ASK_DELAY_MS = 300;

/** The next three times of a schedule, as the hub reckons them; null without a schedule. */
export function useNextRuns(trigger: Extract<AutomationTrigger, { kind: 'schedule' }> | null): NextRuns | null {
  const key = trigger && JSON.stringify(trigger);
  const [answer, setAnswer] = useState<{ key: string; runs: NextRuns } | null>(null);
  useEffect(() => {
    if (key === null) return;
    let gone = false;
    const timer = setTimeout(() => {
      const say = (runs: NextRuns) => { if (!gone) setAnswer({ key, runs }); };
      callApiWithStatus('POST /api/automations/next-runs', { body: JSON.parse(key) }).then(
        (result) => say(result.status === 200 ? { kind: 'times', times: (result.body as { times: string[] }).times } : { kind: 'failed' }),
        () => say({ kind: 'failed' }),
      );
    }, ASK_DELAY_MS);
    return () => {
      gone = true;
      clearTimeout(timer);
    };
  }, [key]);
  if (key === null) return null;
  return answer?.key === key ? answer.runs : { kind: 'waiting' };
}
