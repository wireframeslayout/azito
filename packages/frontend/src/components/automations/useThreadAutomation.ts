import { useCallback, useEffect, useRef, useState } from 'react';
import type { AutomationView } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { useLoaded } from '../../hooks/useLoaded';
import type { SessionRefusal } from '../chat/sessionErrors';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';

/** Notices that come in a row are read for once, no more often than this. */
export const AUTOMATION_RELOAD_MS = 1000;
/** After the time of the next run, the hub has had a moment to move it on. */
const PAST_NEXT_RUN_MS = 2000;
/** The longest a timer can wait. */
const LONGEST_TIMER_MS = 2_147_483_647;

export interface ThreadAutomation {
  /** `undefined` until it is known. */
  automation: AutomationView | null | undefined;
  error: SessionRefusal | null;
  /** Reads again, and says the number of that read: `readSeq` reaches it once it has arrived. */
  reload: () => number;
  readSeq: number;
  /** Says at once what a request has just answered, until a read made after it arrives. */
  set: (automation: AutomationView) => void;
}

/**
 * The automation of a thread, read again when the hub says it changed and when its next time has passed. Nothing is asked
 * about a thread that has none (`has`, as the thread itself says).
 */
export function useThreadAutomation(threadId: number, has: boolean, isVisible: boolean): ThreadAutomation {
  const loaded = useLoaded<{ automations: AutomationView[] }>(`${threadId}:${has}`, async () => (has
    ? callApiWithStatus('GET /api/automations', { query: { threadId: String(threadId) } })
    : { status: 200, body: { automations: [] } }));
  const { data, dataSeq, refresh } = loaded;
  const [said, setSaid] = useState<{ seq: number; automation: AutomationView } | null>(null);
  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  const missed = useRef(false);
  const visible = useRef(isVisible);
  visible.current = isVisible;

  // Not put off by further notices, so the last one is always followed by a read.
  const reload = useCallback(() => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      if (visible.current) refresh();
      else missed.current = true;
    }, AUTOMATION_RELOAD_MS);
  }, [refresh]);
  useEffect(() => () => {
    clearTimeout(timer.current);
    timer.current = undefined;
  }, [reload]);
  useEffect(() => {
    if (!isVisible || !missed.current) return;
    missed.current = false;
    refresh();
  }, [isVisible]);
  useNotificationChannel({
    onThreadUpdated: (id) => { if (id === threadId) reload(); },
    onAutomationPaused: (id) => { if (id === threadId) reload(); },
    onConnected: reload,
  });

  const read = data ? data.automations[0] ?? null : undefined;
  const automation = said && said.automation.threadId === threadId && dataSeq < said.seq ? said.automation : read;

  const nextRunAt = automation?.enabled ? automation.nextRunAt : null;
  useEffect(() => {
    if (!nextRunAt) return;
    const wait = Date.parse(nextRunAt) - Date.now() + PAST_NEXT_RUN_MS;
    // One that has passed already is not asked about again and again.
    if (wait <= 0) return;
    const due = setTimeout(reload, Math.min(wait, LONGEST_TIMER_MS));
    return () => clearTimeout(due);
  }, [nextRunAt, reload]);

  return {
    automation,
    error: data ? null : loaded.error,
    reload: refresh,
    readSeq: dataSeq,
    set: (next) => setSaid({ seq: refresh(), automation: next }),
  };
}
