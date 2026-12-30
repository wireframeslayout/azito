import { replaceTabId } from '../../../../hooks/paneLayoutTree';
import { kindFor } from './tabKinds';
import { activeKey, closeTab, selectTab, setTabData } from './tabsState';
import type { KnownTab, TabsState } from './tabTypes';

/**
 * Moves saved tabs to the name a merged server is now known by (`aliases` of GET /api/servers), with their ids, their
 * places in the panes and the openers. Of two tabs that end up with one id, the one that already had it stays.
 *
 * TODO(#313): compatibility for one release only, as `lib/serverAliasTabs.ts` of the current screen.
 */
export function renameServers(state: TabsState, aliases: ReadonlyMap<string, string>): TabsState {
  const currentName = (name: string): string => aliases.get(name) ?? name;
  let next = state;
  for (const tab of state.tabs) {
    if (tab.status !== 'ok') continue;
    const kind = kindFor(tab);
    const data = kind.renameServer(tab.data, currentName);
    const key = kind.idOf(data);
    // What a tab keeps may name the server without its id doing so; the same state comes back when nothing changes.
    if (key === tab.key) {
      next = setTabData(next, tab.key, data);
      continue;
    }
    next = { ...next, tabs: next.tabs.map((t) => (t.openerId === tab.key ? { ...t, openerId: key } : t)) };
    if (next.tabs.some((t) => t.key === key)) {
      const selected = activeKey(next) === tab.key;
      next = closeTab(next, tab.key);
      if (selected) next = selectTab(next, key);
    } else {
      next = {
        tabs: next.tabs.map((t) => (t.key === tab.key ? ({ ...t, key, data } as KnownTab) : t)),
        layout: { ...next.layout, root: replaceTabId(next.layout.root, tab.key, key) },
      };
    }
  }
  return next;
}
