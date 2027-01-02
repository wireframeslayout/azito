import { useEffect, useRef } from 'react';
import { useLocation, useNavigationType } from 'react-router-dom';
import type { TabSet } from '../frame/next/tabs/useNextTabs';
import type { OpenPlace, OpenTab, TabData } from '../frame/next/tabs/tabTypes';
import type { ThreadDetail } from './threadTypes';

/** A run in one of these goes on, or waits for the person. */
const AT_WORK: ReadonlySet<string> = new Set(['open', 'running', 'in_progress', 'waiting_input', 'phase_review', 'pending_approval']);

/**
 * How often the browser has gone back or forward since the page was loaded. A reload is a `POP` to the router too, and is no
 * going back: what it shows is opened anew.
 */
let travels = 0;
window.addEventListener('popstate', () => { travels += 1; });

interface ShownRunOptions {
  thread: ThreadDetail | null | undefined;
  tabs: Pick<TabSet, 'activeId' | 'items' | 'setData'> & { open: OpenTab<OpenPlace> };
  /** The conversation asked for, or remembered, as the thread is opened. */
  sessionId: number | undefined;
  /** The run asked for. */
  showRun: number | undefined;
  onRunShown: (() => void) | undefined;
  isVisible: boolean;
}

/**
 * Brings a thread's run forward, the one place that does: the run asked for, or, as the thread is opened or seen again, the
 * one at work where it is the conversations that would be in front and none in particular was asked for. None is brought forward for a
 * thread come to by "back" or "forward": that would add an entry to the history, and "forward" would be lost.
 * A workflow tab that was left on another run is turned to the one at work then too (also by a reload, not by "back" or
 * "forward"), and stays where it is in front or not; not one the person chose when that run was there already. Runs that
 * start while the thread is looked at are only told of, by the tab itself.
 */
export function useShownRun({ thread, tabs, sessionId, showRun, onRunShown, isVisible }: ShownRunOptions): void {
  const asked = useRef(sessionId);
  const opened = useRef(false);
  const navigation = useNavigationType();
  // The first entry of a page is a `POP` too: it has no key of its own yet.
  const traversed = useLocation().key !== 'default' && navigation === 'POP';
  /** `travels` as the thread was last put away: the router keeps saying `POP` of a "back" made before that. */
  const putAwayAt = useRef<number | null>(null);
  const [tab] = tabs.items.flatMap(({ key, tab: held }) => (
    held.status === 'ok' && held.kind === 'workflow' ? [{ key, runId: (held.data as TabData['workflow']).runId }] : []
  ));
  /** The newest run there was when the run the tab shows was last changed: what was chosen was chosen over it. */
  const chosenOver = useRef(0);
  const shownRun = useRef(tab?.runId);
  useEffect(() => {
    if (shownRun.current === tab?.runId) return;
    shownRun.current = tab?.runId;
    chosenOver.current = thread?.run?.id ?? 0;
  }, [tab?.runId]);
  useEffect(() => {
    if (!thread) return;
    if (showRun !== undefined) {
      opened.current = true;
      // Asked for by name, over whatever there is.
      chosenOver.current = thread.run?.id ?? 0;
      tabs.open('workflow', { threadId: thread.id, runId: showRun });
      onRunShown?.();
      return;
    }
    const first = !opened.current;
    // Put away, it is opened anew by being seen again.
    opened.current = isVisible;
    if (!isVisible) putAwayAt.current = travels;
    const stayed = putAwayAt.current === travels;
    const { run } = thread;
    if (!isVisible || !first || run?.engine !== 'steps' || !AT_WORK.has(run.status)) return;
    if (tab?.runId === run.id || chosenOver.current >= run.id) return;
    const inFront = tabs.activeId === null || tabs.activeId === `conversations:${thread.id}`;
    if ((!traversed || stayed) && asked.current === undefined && inFront) tabs.open('workflow', { threadId: thread.id, runId: run.id });
    else if (tab && !(travels > 0 && navigation === 'POP' && !stayed)) tabs.setData(tab.key, { threadId: thread.id, runId: run.id });
    // What is asked for, and the thread once it is read; not what is done with the tabs afterwards.
  }, [thread?.id, showRun, isVisible]);
}
