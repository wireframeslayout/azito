import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import { listPanes } from '../../../../hooks/paneLayoutTree';
import { isAnythingOpen } from '../../../../lib/closeOnBack';
import { isGlobalPagePath } from '../../../../paths';
import { asksToOpen } from '../openRequest';
import { isPassedOver, markerOf, takeDropped } from '../mobile/BackCloses';
import { readLayers } from '../mobile/mobileLayers';
import { drawnSets, subscribeOpenTabs } from '../tabs/openTabs';
import type { TabsState } from '../tabs/tabTypes';
import { setEntryCheck, settleEntry } from './entrySettled';
import { historyIndex } from './historyIndex';
import { awaitsThread, lookOf, numbersOf, recordedOf, restorePlan, stepFor, upperLookOf, viewOf, type RestorePlan, type View } from './tabHistory';

/** The entry of a sheet or dialog, open or not. */
const isLayered = (state: unknown): boolean => readLayers(state).sheet !== null || markerOf(state) !== null;

/**
 * Whether one "back" from the entry closes what is over the screen, and the tabs stay as they are. The entry of a dialog
 * that is gone is not such a one: passing it is judged by what is seen.
 */
function closesSomething(state: unknown, narrow: boolean): boolean {
  const { sheet, detail } = readLayers(state);
  if (sheet !== null || (narrow && detail !== null)) return true;
  const marker = markerOf(state);
  return marker !== null && (takeDropped(marker) || isAnythingOpen());
}

/** Whether the history is no longer at the entry this draw is of. */
const isStale = (key: string): boolean => {
  const at = (window.history.state as { key?: string } | null)?.key;
  return at !== undefined && at !== key;
};

const drawnStates = (): Map<string, TabsState> => new Map([...drawnSets()].map(([key, set]) => [key, set.state]));
const select = ({ selections }: RestorePlan): void => selections.forEach(({ set, key }) => drawnSets().get(set)!.select(key));
const sameTabSelection = (before: ReadonlyMap<string, TabsState> | null, after: ReadonlyMap<string, TabsState>): boolean => {
  if (before === null || before.size !== after.size) return false;
  for (const [key, oldState] of before) {
    const newState = after.get(key);
    if (!newState) return false;
    const oldPanes = listPanes(oldState.layout.root).map(({ id, activeTabId }) => [id, activeTabId]);
    const newPanes = listPanes(newState.layout.root).map(({ id, activeTabId }) => [id, activeTabId]);
    if (JSON.stringify(oldPanes) !== JSON.stringify(newPanes)) return false;
  }
  return true;
};

/** What is seen on an entry. `narrow`: the list of threads covers the tabs, as a global page does. */
function screenOf(pathname: string, state: unknown, view: View, narrow: boolean): string {
  const { list, sheet, detail } = readLayers(state);
  const covering = narrow && list ? 'list' : isGlobalPagePath(pathname) ? '' : lookOf(view);
  const over = narrow && detail ? `${detail.list}/${detail.item}` : '';
  return `${pathname}|${narrow ? sheet ?? '' : ''}|${covering}|${over}`;
}

/**
 * Ties the tabs that are shown to the history entry: opening and selecting add one, "back" and "forward" select what the
 * entry showed, and an entry that would change nothing on screen is passed over. `opening`: a request is still being
 * looked up, and the entry is not written until what it opens is there.
 */
export function useTabHistory(opening: boolean): void {
  const location = useLocation();
  const navigate = useNavigate();
  const type = useNavigationType();
  const narrow = useIsMobile();
  const memory = useRef({
    key: null as string | null,
    narrow,
    sets: null as ReadonlyMap<string, TabsState> | null,
    index: 0,
    state: null as unknown,
    pathname: '',
    view: null as View | null,
    screen: '',
    /** What was seen where a request to open something was made from. */
    from: null as string | null,
    /** What an entry showed that was left before it could be written, by its key: "forward" to it selects that. */
    unwritten: new Map<string, number[]>(),
    /** While entries of what is gone are passed over: whether the "back" that came to them closed something. */
    passing: null as boolean | null,
    /** The entry of a request that changed nothing is being left. */
    dropping: false,
    /** Numbers of the entry still to be selected: once their set is drawn. */
    wanted: [] as number[],
    /** The screen's tabs as the entry has them, and whether they are drawn so: something else chosen then lets go of the rest. */
    wantedUpper: '',
    reached: false,
  });

  const tie = () => {
    const m = memory.current;
    const { pathname, search, hash, key } = location;
    const resized = m.key === key && m.narrow !== narrow;
    m.narrow = narrow;
    const state = location.state as Record<string, unknown> | null;
    // The sets as they will be once what is selected here is drawn: a selection is not published yet.
    let restored: RestorePlan['sets'] | null = null;

    if (key !== m.key) {
      const leaving = m.state;
      const left = m.pathname;
      const from = m.index;
      const first = m.key === null;
      const back = historyIndex() <= from;
      const marker = markerOf(state);
      // "Back" to the entry a sheet or dialog was opened over: as it was when the person pressed it.
      const closes = m.passing ?? (type === 'POP' && historyIndex() === from - 1 && closesSomething(leaving, narrow));
      // Nothing is taken from an entry that is passed over: what is come to is judged from where the person was.
      if (type === 'POP' && !first && marker !== null && isPassedOver(marker)) {
        Object.assign(m, { key, passing: closes });
        return;
      }
      m.passing = null;
      // Where the history has gone on since this draw, its index is of another entry: this one's is told from the step here.
      const index = isStale(key) ? from + (type === 'PUSH' ? 1 : 0) : historyIndex();
      Object.assign(m, { key, index, state, pathname });
      if (type === 'PUSH' && asksToOpen(pathname, search, state)) m.from = m.screen;
      const covered = (narrow && readLayers(state).list) || isGlobalPagePath(pathname);
      const target = covered ? null : recordedOf(state) ?? m.unwritten.get(key) ?? null;
      if (first) {
        // Loaded anew: the entry says what was on screen, and the saved tabs may have been left by another browser tab.
        if (target) {
          m.view = viewOf(restorePlan(drawnStates(), target).sets, narrow);
          Object.assign(m, { wanted: target, wantedUpper: upperLookOf(m.view), reached: false });
        }
      } else if (type === 'POP') {
        const dropped = m.dropping;
        Object.assign(m, { from: null, dropping: false, wanted: [] });
        if (!dropped && !closes) {
          const plan = target ? restorePlan(drawnStates(), target) : null;
          const view = viewOf(plan?.sets ?? drawnStates(), narrow);
          const screen = screenOf(pathname, state, view, narrow);
          // Also by what is drawn now, which may be ahead of what was noted: passing one entry too many is the worse miss.
          const dead = plan?.upperGone || (screen === m.screen && screen === screenOf(left, leaving, viewOf(drawnStates(), narrow), narrow));
          // Never past the first entry: that would leave the app.
          if (dead && !isLayered(state) && (!back || historyIndex() > 0)) {
            navigate(back ? -1 : 1);
            return;
          }
          if (plan) {
            select(plan);
            restored = plan.sets;
            Object.assign(m, { view, screen, wanted: plan.missing, wantedUpper: upperLookOf(view), reached: false });
          }
        }
      }
    }

    // The history is at an entry this draw is not of, which may be left before it is ever drawn: what is on screen
    // meanwhile is noted for it too.
    const ahead = (window.history.state as { key?: string } | null)?.key;
    if (ahead !== undefined && ahead !== key) m.unwritten.set(ahead, numbersOf(viewOf(drawnStates(), narrow)));

    if (opening || asksToOpen(pathname, search, state)) return;
    // The history has moved on and this draw has not yet: nothing is written, but what is on screen is still noted, so
    // that the entry come to is not taken for one that would change nothing.
    const moved = isStale(key);
    const sets = restored ?? drawnStates();
    const resizeOnly = resized && sameTabSelection(m.sets, sets);
    m.sets = sets;
    let prev = m.view;
    if (m.wanted.length > 0 && m.reached && upperLookOf(viewOf(sets, narrow)) !== m.wantedUpper) m.wanted = [];
    if (m.wanted.length > 0) {
      if (moved) return;
      const plan = restorePlan(sets, m.wanted);
      // Written once it is drawn.
      if (plan.changes) {
        select(plan);
        return;
      }
      m.reached = true;
      // Not written over while a thread has still to draw the tabs the entry names.
      if (awaitsThread(sets, narrow)) return;
      m.wanted = [];
      // Selected for the entry, not chosen by the person.
      prev = null;
    }
    const next = viewOf(sets, narrow);
    const recorded = recordedOf(state);
    const screen = screenOf(pathname, state, next, narrow);
    if (moved) {
      Object.assign(m, { view: next, screen });
      m.unwritten.set(key, numbersOf(next));
      return;
    }
    const unchanged = recorded === null && m.from === screen && historyIndex() > 0;
    m.from = null;
    // What was asked for is what was there: the entry the request added would change nothing.
    if (unchanged) {
      m.dropping = true;
      navigate(-1);
      return;
    }
    const tabViews = numbersOf(next);
    const unchangedResize = resizeOnly && recorded !== null && recorded.length === tabViews.length && recorded.every((number, index) => number === tabViews[index]);
    const step = unchangedResize ? 'none' : resizeOnly ? 'replace' : stepFor(prev, next, recorded);
    Object.assign(m, { view: next, screen });
    // What the entry says is what is on screen, or is about to be written: what was noted for it is not needed any more.
    m.unwritten.delete(key);
    if (step === 'none') {
      settleEntry();
      return;
    }
    const to = `${pathname}${search}${hash}`;
    if (step === 'replace') {
      // On a narrow screen, another tab than the entry had (the list's was closed) is not under the item it showed.
      const another = narrow && recorded !== null && tabViews.some((no) => !recorded.includes(no));
      const replacement: Record<string, unknown> = { ...state, ...(another && { mobileDetail: undefined }), tabViews };
      navigate(to, { replace: true, state: replacement });
      return;
    }
    // The new entry is not one of a sheet or dialog that opened before it, nor shows the item of the one before.
    const rest = { ...(state ?? {}) };
    delete rest.closesOnBack;
    delete rest.mobileDetail;
    if (!narrow) delete rest.mobileList;
    navigate(to, { state: { ...rest, tabViews } });
  };
  const latest = useRef(tie);
  latest.current = tie;

  useEffect(() => latest.current(), [location.key, narrow, opening]);
  useEffect(() => setEntryCheck(() => latest.current()), []);
  // Right after the draw that changed a set, before anything that waits: a sheet that closed with the change looks for
  // its own entry a moment later, and is not to find it still there.
  useEffect(() => {
    let queued = false;
    let gone = false;
    const stop = subscribeOpenTabs(() => {
      if (queued) return;
      queued = true;
      queueMicrotask(() => {
        queued = false;
        if (!gone) latest.current();
      });
    });
    return () => {
      gone = true;
      stop();
    };
  }, []);
}
