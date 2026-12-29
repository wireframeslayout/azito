import { useEffect, useState } from 'react';

const BLANK_MS = 300;
const SLOW_MS = 10_000;

/** `blank`: too soon to say anything; `skeleton`: the shape of what comes; `slow`: say why, and offer to try again. */
export type LoadPhase = 'blank' | 'skeleton' | 'slow';

export function useLoadPhase(waiting: boolean, attempt: number): LoadPhase {
  const [phase, setPhase] = useState<LoadPhase>('blank');
  useEffect(() => {
    if (!waiting) return;
    setPhase(attempt === 0 ? 'blank' : 'skeleton');
    const timers = [
      ...(attempt === 0 ? [setTimeout(() => setPhase('skeleton'), BLANK_MS)] : []),
      setTimeout(() => setPhase('slow'), SLOW_MS),
    ];
    return () => timers.forEach(clearTimeout);
  }, [waiting, attempt]);
  return phase;
}
