import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutomationPreviewView } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { refusalOf } from '../../chat/sessionErrors';

export type Preview =
  | { kind: 'reading' }
  | { kind: 'failed'; error: string; code?: string }
  | { kind: 'read'; view: AutomationPreviewView };

/** What the automation would run, read when asked for. What was read before is not shown while it is read again. */
export function useAutomationPreview(automationId: number): { preview: Preview; read: () => void } {
  const [preview, setPreview] = useState<Preview>({ kind: 'reading' });
  const latest = useRef(0);
  const read = useCallback(() => {
    const mine = ++latest.current;
    const say = (next: Preview) => { if (mine === latest.current) setPreview(next); };
    setPreview({ kind: 'reading' });
    callApiWithStatus('POST /api/automations/:id/preview', { params: { id: String(automationId) } }).then(
      (answer) => say(answer.status === 200
        ? { kind: 'read', view: answer.body as AutomationPreviewView }
        : { kind: 'failed', error: refusalOf(answer.body)?.error ?? `HTTP ${answer.status}`, code: refusalOf(answer.body)?.code }),
      (err: unknown) => say({ kind: 'failed', error: err instanceof Error ? err.message : String(err) }),
    );
  }, [automationId]);
  useEffect(() => {
    read();
    return () => { latest.current += 1; };
  }, [read]);
  return { preview, read };
}
