import { useCallback, useEffect, useRef } from 'react';
import { findPane, findPaneByTab, type LayoutNode } from '../../../../hooks/paneLayoutTree';
import { panelDomId, tabDomId } from './domIds';
import { focusWhenUsable } from './focusWhenUsable';

/** What the keyboard is to get back once the panes have changed: a moved tab, or the selected one after a close. */
type Wanted = { moved: string } | { closed: string; paneId: string };

/** Held above the rows of tabs: a moved tab is drawn anew in the other row. `drawn` is the tree on screen. */
export function useTabFocus(root: LayoutNode, drawn: LayoutNode, focusedPaneId: string, scope: string) {
  const wanted = useRef<Wanted | null>(null);

  useEffect(() => {
    const request = wanted.current;
    if (!request) return;
    let key: string | null;
    if ('moved' in request) key = request.moved;
    else if (findPaneByTab(root, request.closed)) return; // still being asked about
    else key = (findPane(drawn, request.paneId) ?? findPane(drawn, focusedPaneId)!).activeTabId;
    wanted.current = null;
    // The row goes with the last tab that can be closed: the content takes the keyboard then.
    if (key !== null) focusWhenUsable(() => document.getElementById(tabDomId(scope, key)) ?? document.getElementById(panelDomId(scope, key)));
    // Run when the panes change, not on every render.
  }, [root]);

  const moved = useCallback((key: string) => { wanted.current = { moved: key }; }, []);
  const closed = useCallback((key: string, paneId: string) => { wanted.current = { closed: key, paneId }; }, []);
  return { moved, closed };
}
