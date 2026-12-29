import { useCallback, useEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { useChatSessions } from '../../../../hooks/useChatSessions';
import { useConfirm } from '../../../../hooks/useConfirm';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { useThreads } from '../../../../hooks/useThreads';
import { useToast } from '../../../../hooks/useToast';
import { useWorkspaceTargets } from '../../../../hooks/useWorkspaceTargets';
import type { IconName } from '../../../ui/Icon';
import { useReportUnsavedNames } from '../../unsavedWork';
import { kindFor, TAB_KINDS } from './tabKinds';
import { closeTab, forgetTitles, moveTab, openTab, selectTab, setTabData, setTabTitle } from './tabsState';
import { renameServers } from './tabsRename';
import { loadTabs, saveTabs } from './tabsStorage';
import type { NextTab, OpenTab, TabData, TabKind, TabKindName, TabsState } from './tabTypes';

/** A tab with what the tab bar and the content show of it. */
export interface TabItem {
  tab: NextTab;
  key: string;
  title: string;
  icon: { name: IconName; color?: string };
  dirty: boolean;
}

export interface NextTabs {
  items: TabItem[];
  activeId: string | null;
  open: OpenTab;
  select: (key: string) => void;
  close: (key: string) => void;
  move: (key: string, toIndex: number) => void;
  setTitle: (key: string, title: string) => void;
  setData: (key: string, data: TabData[TabKindName]) => void;
  setDirty: (key: string, dirty: boolean) => void;
  /** A tab whose content could not be drawn: the person does not see it. */
  setFailed: (key: string, failed: boolean) => void;
}

/** Keeps the saved tabs up to date, and says once when the browser does not take them. */
function usePersistedTabs() {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const [initial] = useState(loadTabs);
  const [state, setState] = useState(initial.state);
  const warned = useRef(false);

  useEffect(() => {
    // Only a change is written: opening the screen alone leaves the saved value as another tab of the browser left it.
    if (state === initial.state || (initial.canSave && saveTabs({ state, envelope: initial.envelope })) || warned.current) return;
    warned.current = true;
    showToast(t('frame.next.tabs.saveFailed'), { error: true });
  }, [state, initial, showToast, t]);

  return [state, setState] as const;
}

/** Tabs saved under a server's old name follow it once this page load has the list: they would wait for it for ever. */
function useRenamedServers(tabs: TabsState['tabs'], setState: (update: (current: TabsState) => TabsState) => void): void {
  const { servers, serversLoaded } = useServerStatuses();
  useEffect(() => {
    if (!serversLoaded) return;
    const aliases = new Map(servers.flatMap((server) => (server.aliases ?? []).map((old) => [old, server.name] as const)));
    if (aliases.size > 0) setState((current) => renameServers(current, aliases));
  }, [servers, serversLoaded, tabs, setState]);
}

/** A `read` device keeps no name made from what was said: they are written back when the thing can be read again. */
function useForgottenTitles(readOnly: boolean, tabs: TabsState['tabs'], setState: (update: (current: TabsState) => TabsState) => void): void {
  useEffect(() => {
    if (readOnly) setState((current) => forgetTitles(current, (tab) => kindFor(tab).isTitlePrivate));
  }, [readOnly, tabs, setState]);
}

/** A set of tab keys, with a stable way of putting one in or taking it out. */
function useKeySet(): [ReadonlySet<string>, (key: string, included: boolean) => void] {
  const [keys, setKeys] = useState<ReadonlySet<string>>(() => new Set());
  const set = useCallback((key: string, included: boolean) => {
    setKeys((current) => {
      if (current.has(key) === included) return current;
      const next = new Set(current);
      if (included) next.add(key);
      else next.delete(key);
      return next;
    });
  }, []);
  return [keys, set];
}

/** `covered`: a global page stands over the tabs, so none of them is being looked at. */
export function useNextTabs(covered: boolean): NextTabs {
  const { t } = useTranslation('workspace');
  const confirm = useConfirm();
  const chats = useChatSessions();
  const { threads } = useThreads();
  const readOnly = useIsReadOnly();
  const { setActiveTabId, setWatchedThreadId } = useWorkspaceTargets();
  const [state, setState] = usePersistedTabs();
  useRenamedServers(state.tabs, setState);
  useForgottenTitles(readOnly, state.tabs, setState);
  const [dirty, setDirty] = useKeySet();
  const [failed, setFailed] = useKeySet();

  const items: TabItem[] = state.tabs.map((tab) => {
    const common = { tab, key: tab.key, dirty: dirty.has(tab.key) };
    if (tab.status === 'unknown') {
      return { ...common, title: tab.title ?? t('workspace:frame.next.tabs.unknownTitle'), icon: { name: 'warning' } };
    }
    const kind = kindFor(tab);
    // Not even before it is taken out.
    const title = kind.title(tab.data, readOnly && kind.isTitlePrivate ? null : tab.title, { t, chats, threads });
    return { ...common, title, icon: kind.icon(tab.data, title) };
  });

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const asking = useRef(false);

  const open = useCallback(<K extends TabKindName>(kind: K, data: TabData[K], title: string | null = null) => {
    const key = (TAB_KINDS[kind] as TabKind<TabData[K]>).idOf(data);
    setState((current) => openTab(current, { key, kind, data, title }));
  }, [setState]);
  const select = useCallback((key: string) => setState((current) => selectTab(current, key)), [setState]);
  const move = useCallback((key: string, toIndex: number) => setState((current) => moveTab(current, key, toIndex)), [setState]);
  const setTitle = useCallback((key: string, title: string) => setState((current) => setTabTitle(current, key, title)), [setState]);
  const setData = useCallback((key: string, data: TabData[TabKindName]) => setState((current) => setTabData(current, key, data)), [setState]);
  const close = useCallback((key: string) => {
    const item = itemsRef.current.find((i) => i.key === key);
    if (!item || asking.current) return;
    const remove = () => {
      setState((current) => closeTab(current, key));
      setDirty(key, false);
    };
    const question = item.tab.status === 'ok'
      ? kindFor(item.tab).closeConfirm({ dirty: item.dirty, name: item.title, t })
      : null;
    if (!question) {
      remove();
      return;
    }
    asking.current = true;
    void confirm({ ...question, danger: true })
      .then((ok) => { if (ok) remove(); })
      .finally(() => { asking.current = false; });
  }, [confirm, setDirty, setState, t]);

  useReportUnsavedNames(items.filter((item) => item.dirty).map((item) => item.title));

  const hasDirty = items.some((item) => item.dirty);
  useEffect(() => {
    if (!hasDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasDirty]);

  // The selected tab counts as watched (its conversation is not announced); one that cannot be shown or seen does not.
  const shown = state.tabs.find((tab) => tab.key === state.activeId);
  const seen = shown?.status === 'ok' && !failed.has(shown.key) && !covered ? shown : null;
  const shownId = seen ? kindFor(seen).watchedId(seen.data) : null;
  const shownThreadId = seen ? kindFor(seen).threadOf(seen.data) : null;
  useEffect(() => { setActiveTabId(shownId); }, [shownId, setActiveTabId]);
  useEffect(() => { setWatchedThreadId(shownThreadId); }, [shownThreadId, setWatchedThreadId]);
  useEffect(() => () => setActiveTabId(null), [setActiveTabId]);
  useEffect(() => () => setWatchedThreadId(null), [setWatchedThreadId]);

  return { items, activeId: state.activeId, open: open as OpenTab, select, close, move, setTitle, setData, setDirty, setFailed };
}
