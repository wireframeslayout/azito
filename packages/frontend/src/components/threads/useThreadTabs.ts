import { useCallback, useEffect, useState } from 'react';
import { panelDomId } from '../frame/next/tabs/domIds';
import { TAB_KINDS } from '../frame/next/tabs/tabKinds';
import { loadTabs, saveTabs } from '../frame/next/tabs/tabsStorage';
import type { OpenPlace, OpenTab, TabBodyProps, TabData, TabKind, TabKindName } from '../frame/next/tabs/tabTypes';
import { useTabSet, type TabSet, type TabSetConfig } from '../frame/next/tabs/useNextTabs';
import { threadRules } from './threadRules';
import { threadTabsKey } from './threadTabsStorage';

/** What the tab around the thread is asked and told. */
export type ThreadTabHost = Pick<TabBodyProps<TabData['thread']>, 'open' | 'setDirty' | 'setWatched'>;

function threadConfig(threadId: number): TabSetConfig {
  const rules = threadRules(threadId);
  const key = threadTabsKey(threadId);
  return { rules, storageKey: key, load: () => loadTabs(key, rules), save: (saved) => saveTabs(key, saved) };
}

/** The element id of the content of a tab inside a thread. */
export function threadPanelId<K extends TabKindName>(threadId: number, kind: K, data: TabData[K]): string {
  return panelDomId(`thread-${threadId}-`, (TAB_KINDS[kind] as TabKind<TabData[K]>).idOf(data));
}

/** The tabs inside a thread. What only the screen's own tabs show is opened there. */
export function useThreadTabs(threadId: number, { open, setDirty, setWatched }: ThreadTabHost): TabSet {
  const [config] = useState(() => threadConfig(threadId));
  const tabs = useTabSet(config);
  const openHere = tabs.open;

  const openEither = useCallback(<K extends TabKindName>(kind: K, data: TabData[K], title?: string | null, place?: OpenPlace) => {
    if (TAB_KINDS[kind].level === 'screen') open(kind, data, title);
    else openHere(kind, data, title, place);
  }, [open, openHere]);

  const unsaved = tabs.items.flatMap((item) => item.unsaved);
  const unsavedNames = JSON.stringify(unsaved);
  useEffect(() => {
    if (unsaved.length === 0) return;
    setDirty(true, unsaved);
    return () => setDirty(false);
    // The callback is made anew at every render; the names are what changes.
  }, [unsavedNames]);

  // Its conversations count as watched by what the thread's own tab keeps. Another tab counts as itself, and one that
  // cannot be shown as nothing that is announced: the conversation behind it is not being looked at.
  const focused = tabs.items.find((item) => item.key === tabs.activeId);
  const watched = !focused || (focused.tab.status === 'ok' && focused.tab.kind === 'conversations') ? null : tabs.watchedId ?? focused.key;
  useEffect(() => {
    setWatched(watched);
    // As above.
  }, [watched]);

  return { ...tabs, open: openEither as OpenTab<OpenPlace> };
}
