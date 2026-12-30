import { threadTabScope } from '../../../threads/domIds';
import { panelDomId } from '../tabs/domIds';
import { focusWhenUsable } from '../tabs/focusWhenUsable';
import type { TabBodyProps, TabData } from '../tabs/tabTypes';

/**
 * Keeps what a tab is now of. Where that changes its id, the tab is put in its own place under the new one (a saved tab
 * whose id does not fit what it keeps is not read again); a tab of that id that is already there is selected instead.
 */
export function moveTab<K extends 'git' | 'diff'>(
  kind: K,
  idOf: (data: TabData[K]) => string,
  { data, setData, replace }: Pick<TabBodyProps<TabData[K]>, 'data' | 'setData' | 'replace'>,
  threadId: number,
  next: TabData[K],
): void {
  const from = idOf(data);
  const to = idOf(next);
  if (from === to) {
    setData(next);
    return;
  }
  const scope = threadTabScope(threadId);
  const focused = document.activeElement;
  // The keyboard goes with the tab when it was in it (a list that closed leaves it on nothing).
  const had = focused === document.body || !!document.getElementById(panelDomId(scope, from))?.contains(focused);
  replace(kind, next);
  if (had) focusWhenUsable(() => document.getElementById(panelDomId(scope, to)));
}
