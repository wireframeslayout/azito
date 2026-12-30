import { useEffect, useRef } from 'react';
import { useLocation, useNavigate, useNavigationType } from 'react-router-dom';
import { useIsMobile } from '../../../../hooks/useIsMobile';
import { isGlobalPagePath } from '../../../../paths';
import { asksToOpen } from '../openRequest';
import { readLayers } from '../mobile/mobileLayers';
import { drawnSets, subscribeOpenTabs } from '../tabs/openTabs';
import type { TabsState } from '../tabs/tabTypes';
import { historyIndex } from './historyIndex';
import { lookOf, numbersOf, recordedOf, restorePlan, stepFor, viewOf, type RestorePlan, type View } from './tabHistory';

/** An entry that "back" leaves by closing what is over the screen (a sheet, a dialog): the tabs are not taken back with it. */
const closesSomething = (state: unknown): boolean => readLayers(state).sheet !== null || hasMarker(state);
const hasMarker = (state: unknown): boolean => (state as { closesOnBack?: number } | null)?.closesOnBack !== undefined;

const drawnStates = (): Map<string, TabsState> => new Map([...drawnSets()].map(([key, set]) => [key, set.state]));
const select = ({ selections }: RestorePlan): void => selections.forEach(({ set, key }) => drawnSets().get(set)!.select(key));

/** What is seen on an entry. `narrow`: the list of threads covers the tabs, as a global page does. */
function screenOf(pathname: string, state: unknown, view: View, narrow: boolean): string {
  const { list, sheet } = readLayers(state);
  const covering = narrow && list ? 'list' : isGlobalPagePath(pathname) ? '' : lookOf(view);
  return `${pathname}|${narrow ? sheet ?? '' : ''}|${covering}`;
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
    index: 0,
    state: null as unknown,
    view: null as View | null,
    screen: '',
    /** What was seen where a request to open something was made from. */
    from: null as string | null,
    /** The entry of a request that changed nothing is being left. */
    dropping: false,
    /** Numbers to be selected once their set is drawn. */
    wanted: [] as number[],
  });

  const tie = () => {
    const m = memory.current;
    const { pathname, search, hash, key } = location;
    const state = location.state as Record<string, unknown> | null;
    // The sets as they will be once what is selected here is drawn: a selection is not published yet.
    let restored: RestorePlan['sets'] | null = null;

    if (key !== m.key) {
      const leaving = m.state;
      const back = historyIndex() <= m.index;
      const first = m.key === null;
      Object.assign(m, { key, index: historyIndex(), state });
      if (type === 'PUSH' && asksToOpen(pathname, search, state)) m.from = m.screen;
      if (type === 'POP' && !first) {
        const dropped = m.dropping;
        Object.assign(m, { from: null, dropping: false, wanted: [] });
        if (!dropped && !closesSomething(leaving)) {
          const target = recordedOf(state);
          const covered = (narrow && readLayers(state).list) || isGlobalPagePath(pathname);
          const plan = target && !covered ? restorePlan(drawnStates(), target) : null;
          const view = viewOf(plan?.sets ?? drawnStates(), narrow);
          const screen = screenOf(pathname, state, view, narrow);
          const dead = plan?.upperGone || screen === m.screen;
          // Never past the first entry: that would leave the app.
          if (dead && !closesSomething(state) && (!back || historyIndex() > 0)) {
            navigate(back ? -1 : 1);
            return;
          }
          if (plan) {
            select(plan);
            restored = plan.sets;
            Object.assign(m, { view, screen, wanted: plan.missing });
          }
        }
      }
    }

    // The history has moved on and this draw has not yet: the next one writes.
    const at = (window.history.state as { key?: string } | null)?.key;
    if (opening || asksToOpen(pathname, search, state) || (at !== undefined && at !== key)) return;
    let sets = restored ?? drawnStates();
    const late = restorePlan(sets, m.wanted);
    if (late.selections.length > 0) {
      select(late);
      m.wanted = late.missing;
      sets = new Map(late.sets);
    }
    const next = viewOf(sets, narrow);
    // Taken as seen already: selecting it is not the person's choice.
    const prev = late.selections.length > 0 ? next : m.view;
    const recorded = recordedOf(state);
    const screen = screenOf(pathname, state, next, narrow);
    const unchanged = recorded === null && m.from === screen && historyIndex() > 0;
    m.from = null;
    // What was asked for is what was there: the entry the request added would change nothing.
    if (unchanged) {
      m.dropping = true;
      navigate(-1);
      return;
    }
    const step = stepFor(prev, next, recorded);
    Object.assign(m, { view: next, screen });
    if (step === 'none') return;
    const to = `${pathname}${search}${hash}`;
    const tabViews = numbersOf(next);
    if (step === 'replace') {
      navigate(to, { replace: true, state: { ...state, tabViews } });
      return;
    }
    // The new entry is not one of a sheet or dialog that opened before it.
    const { closesOnBack: _, ...rest } = state ?? {};
    navigate(to, { state: { ...rest, tabViews } });
  };
  const latest = useRef(tie);
  latest.current = tie;

  useEffect(() => latest.current(), [location.key, narrow, opening]);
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
