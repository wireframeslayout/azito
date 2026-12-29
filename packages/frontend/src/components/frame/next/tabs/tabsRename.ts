import { kindFor } from './tabKinds';
import type { KnownTab, TabsState } from './tabTypes';

/**
 * Moves saved tabs to the name a merged server is now known by (`aliases` of GET /api/servers), with their ids, the
 * selection and the openers. Of two tabs that end up with one id, the one that already had it stays.
 *
 * TODO(#313): compatibility for one release only, as `lib/serverAliasTabs.ts` of the current screen.
 */
export function renameServers(state: TabsState, aliases: ReadonlyMap<string, string>): TabsState {
  const currentName = (name: string): string => aliases.get(name) ?? name;
  const renames = new Map<string, string>();
  const renamed = state.tabs.map((tab) => {
    if (tab.status !== 'ok') return tab;
    const kind = kindFor(tab);
    const data = kind.renameServer(tab.data, currentName);
    const key = kind.idOf(data);
    if (key === tab.key) return tab;
    renames.set(tab.key, key);
    return { ...tab, key, data } as KnownTab;
  });
  if (renames.size === 0) return state;

  const follow = (key: string | null): string | null => (key === null ? null : renames.get(key) ?? key);
  const taken = new Set(state.tabs.filter((tab) => !renames.has(tab.key)).map((tab) => tab.key));
  const tabs = renamed.filter((tab, index) => {
    if (!renames.has(state.tabs[index].key)) return true;
    if (taken.has(tab.key)) return false;
    taken.add(tab.key);
    return true;
  });
  return { tabs: tabs.map((tab) => ({ ...tab, openerId: follow(tab.openerId) })), activeId: follow(state.activeId) };
}
