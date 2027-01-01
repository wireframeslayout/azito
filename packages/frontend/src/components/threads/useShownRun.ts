import { useEffect, useRef } from 'react';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import type { OpenPlace, OpenTab } from '../frame/next/tabs/tabTypes';
import type { ThreadDetail } from './threadTypes';

/** A run in one of these goes on, or waits for the person. */
const AT_WORK: ReadonlySet<string> = new Set(['open', 'running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval']);

interface ShownRunOptions {
  thread: ThreadDetail | null | undefined;
  tabs: Pick<TabSet, 'activeId'> & { open: OpenTab<OpenPlace> };
  /** The conversation asked for, or remembered, as the thread is opened. */
  sessionId: number | undefined;
  /** The run asked for. */
  runId: number | undefined;
  onRunShown: (() => void) | undefined;
}

/**
 * Brings a thread's run forward: the one asked for, or, as the thread is opened, the one at work where it is the
 * conversations that would be in front and none in particular was asked for.
 */
export function useShownRun({ thread, tabs, sessionId, runId, onRunShown }: ShownRunOptions): void {
  const asked = useRef(sessionId);
  const opened = useRef(false);
  useEffect(() => {
    if (!thread) return;
    const first = !opened.current;
    opened.current = true;
    if (runId !== undefined) {
      tabs.open('workflow', { threadId: thread.id, runId });
      onRunShown?.();
      return;
    }
    const { run } = thread;
    const inFront = tabs.activeId === null || tabs.activeId === `conversations:${thread.id}`;
    if (first && asked.current === undefined && inFront && run?.engine === 'steps' && AT_WORK.has(run.status)) {
      tabs.open('workflow', { threadId: thread.id, runId: run.id });
    }
    // What is asked for, and the thread once it is read; not what is done with the tabs afterwards.
  }, [thread?.id, runId]);
}
