import { useEffect, useState } from 'react';
import { api } from '../../../api/client';
import { errorMessageOf } from '../../../lib/apiResult';
import type { ClientScope, IssuedPairingCode, PairingCodeStatus } from '../../../types/client';

const STATUS_POLL_MS = 2000;

export interface ShownCode {
  id: number;
  code: string;
  /** This browser's clock, so that a hub with a different one does not skew the countdown. */
  expiresAt: number;
  status: PairingCodeStatus;
}

/** Issues a pairing code and follows it until it is used or stops being usable. */
export function usePairingCode(onRegistered: () => void) {
  const [shown, setShown] = useState<ShownCode | null>(null);
  const [now, setNow] = useState(Date.now);
  const [issuing, setIssuing] = useState(false);
  const [failed, setFailed] = useState(false);

  const issue = async (scope: ClientScope) => {
    setIssuing(true);
    setFailed(false);
    try {
      const body = await api<IssuedPairingCode>('/pairing-codes', { method: 'POST', body: JSON.stringify({ scope }) });
      if (errorMessageOf(body) !== null) setFailed(true);
      else {
        setNow(Date.now());
        setShown({ id: body.id, code: body.code, expiresAt: Date.now() + body.ttlSeconds * 1000, status: 'pending' });
      }
    } catch {
      setFailed(true);
    }
    setIssuing(false);
  };

  const pendingId = shown?.status === 'pending' ? shown.id : null;
  useEffect(() => {
    if (pendingId === null) return;
    const clock = setInterval(() => setNow(Date.now()), 1000);
    const poll = setInterval(() => {
      // A missed poll is simply asked again.
      api<{ status?: PairingCodeStatus }>(`/pairing-codes/${pendingId}`).then(({ status }) => {
        if (!status || status === 'pending') return;
        setShown((current) => (current?.id === pendingId ? { ...current, status } : current));
        if (status === 'used') onRegistered();
      }).catch(() => {});
    }, STATUS_POLL_MS);
    return () => { clearInterval(clock); clearInterval(poll); };
  }, [pendingId, onRegistered]);

  const secondsLeft = shown ? Math.max(0, Math.ceil((shown.expiresAt - now) / 1000)) : 0;
  return { shown, secondsLeft, issuing, failed, issue };
}
