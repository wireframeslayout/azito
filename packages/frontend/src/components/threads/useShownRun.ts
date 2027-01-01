import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import type { OpenPlace, OpenTab, TabData } from '../frame/next/tabs/tabTypes';
import type { ThreadDetail } from './threadTypes';

/** A run in one of these goes on, or waits for the person. */
const AT_WORK: ReadonlySet<string> = new Set(['open', 'running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval']);

/**
 * Whether the browser has gone back or forward since the page was loaded. A reload is a `POP` to the router too, and is no
 * going back: what it shows is opened anew.
 */
let wentBackOrForward = false;
window.addEventListener('popstate', () => { wentBackOrForward = true; });

interface ShownRunOptions {
  thread: ThreadDetail | null | undefined;
  tabs: Pick<TabSet, 'activeId' | 'items' | 'setData'> & { open: OpenTab<OpenPlace> };
  /** The conversation asked for, or remembered, as the thread is opened. */
  sessionId: number | undefined;
  /** The run asked for. */
  showRun: number | undefined;
  onRunShown: (() => void) | undefined;
}

/**
 * Brings a thread's run forward, the one place that does: the run asked for, or, as the thread is opened, the one at work
 * where it is the conversations that would be in front and none in particular was asked for. None is brought forward for a
 * thread come to by "back" or "forward": that would add an entry to the history, and "forward" would be lost.
 * A workflow tab that was left on another run is turned to the one at work as the thread is opened (also by a reload, not
 * by "back" or "forward"), and stays where it is in front or not. Later runs are only told of, by the tab itself.
 */
export function useShownRun({ thread, tabs, sessionId, showRun, onRunShown }: ShownRunOptions): void {
  const asked = useRef(sessionId);
  const opened = useRef(false);
  const navigation = useNavigationType();
  // The first entry of a page is a `POP` too: it has no key of its own yet.
  const traversed = useLocation().key !== 'default' && navigation === 'POP';
  useEffect(() => {
    if (!thread) return;
    const first = !opened.current;
    opened.current = true;
    if (showRun !== undefined) {
      tabs.open('workflow', { threadId: thread.id, runId: showRun });
      onRunShown?.();
      return;
    }
    const { run } = thread;
    if (!first || run?.engine !== 'steps' || !AT_WORK.has(run.status)) return;
    const [tab] = tabs.items.flatMap(({ key, tab: held }) => (
      held.status === 'ok' && held.kind === 'workflow' ? [{ key, runId: (held.data as TabData['workflow']).runId }] : []
    ));
    if (tab?.runId === run.id) return;
    const inFront = tabs.activeId === null || tabs.activeId === `conversations:${thread.id}`;
    if (!traversed && asked.current === undefined && inFront) tabs.open('workflow', { threadId: thread.id, runId: run.id });
    else if (tab && !(wentBackOrForward && navigation === 'POP')) tabs.setData(tab.key, { threadId: thread.id, runId: run.id });
    // What is asked for, and the thread once it is read; not what is done with the tabs afterwards.
  }, [thread?.id, showRun]);
}
