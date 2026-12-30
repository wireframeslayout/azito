import { useEffect, useMemo, useState, useSyncExternalStore } from 'react';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { useBrowserKeepalive, type BrowserGroupRef } from '../../../../hooks/useBrowserKeepalive';
import { collectOpenTabs, subscribeOpenTabs } from '../tabs/openTabs';

/** The browsers that have a tab, each once, as a string: the same browsers give the same one. */
function openBrowsers(): string {
  const found = collectOpenTabs().flatMap((tab) => (
    tab.kind === 'browser' ? [JSON.stringify({ serverName: tab.data.serverName, pageId: tab.data.groupId })] : []
  ));
  return `[${[...new Set(found)].sort().join()}]`;
}

/** Keeps every browser that has a tab alive, seen or not: among the screen's tabs and inside the threads among them. */
export function useNextBrowserKeepalive(): void {
  const readOnly = useIsReadOnly();
  const signature = useSyncExternalStore(subscribeOpenTabs, openBrowsers);
  // Counts the returns to the page: timers may have stood still while it was away.
  const [returns, setReturns] = useState(0);

  useEffect(() => {
    const returned = () => { if (document.visibilityState === 'visible') setReturns((count) => count + 1); };
    document.addEventListener('visibilitychange', returned);
    return () => document.removeEventListener('visibilitychange', returned);
  }, []);

  // A new array is what makes `useBrowserKeepalive` send.
  const groups = useMemo<BrowserGroupRef[]>(() => (readOnly ? [] : JSON.parse(signature) as BrowserGroupRef[]), [signature, readOnly, returns]);
  useBrowserKeepalive(groups);
}
