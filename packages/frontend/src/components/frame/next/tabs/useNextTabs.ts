import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { useChatSessions } from '../../../../hooks/useChatSessions';
import { useConfirm } from '../../../../hooks/useConfirm';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { useToast } from '../../../../hooks/useToast';
import { useWorkspaceTargets } from '../../../../hooks/useWorkspaceTargets';
import type { IconName } from '../../../ui/Icon';
import { useReportUnsavedNames } from '../../unsavedWork';
import { kindFor, TAB_KINDS } from './tabKinds';
import { TAB_TITLE_IS_PRIVATE } from './tabKindsPrivacy';
import { activeKey, closeTab, focusPane as focusTabPane, forgetTitles, mergePanes, moveTab, moveToSide, openTab, resizeSplit, selectTab, setTabData, setTabTitle, type Side } from './tabsState';
import { renameServers } from './tabsRename';
import { loadTabs, saveTabs, TABS_KEY } from './tabsStorage';
import type { KnownTab, NextTab, OpenTab, TabBodyProps, TabData, TabKind, TabKindName, TabsLayout, TabsState } from './tabTypes';

/** A tab with what the tab bar and the content show of it. */
export interface TabItem {
  tab: NextTab;
  key: string;
  title: string;
  icon: { name: IconName; color?: string };
  dirty: boolean;
  /** Draws the content; null for a tab this version cannot read. */
  Body: ComponentType<TabBodyProps<KnownTab['data']>> | null;
}

export interface NextTabs {
  /** Left to right. */
  items: TabItem[];
  layout: TabsLayout;
  /** The selected tab of the pane last touched. */
  activeId: string | null;
  open: OpenTab;
  select: (key: string) => void;
  close: (key: string) => void;
  /** Reorders within the pane of the tab. */
  move: (key: string, toIndex: number) => void;
  moveTo: (key: string, side: Side, index?: number) => void;
  merge: () => void;
  focusPane: (paneId: string) => void;
  resize: (splitPath: string, ratio: number) => void;
  setTitle: (key: string, title: string) => void;
  setData: (key: string, data: TabData[TabKindName]) => void;
  setDirty: (key: string, dirty: boolean) => void;
  /** A tab whose content could not be drawn: the person does not see it. */
  setFailed: (key: string, failed: boolean) => void;
}

/** What differs between the screen's tabs and the tabs inside one of them. */
export interface TabSetConfig {
  load: () => ReturnType<typeof loadTabs>;
  /** False when the browser did not take it. */
  save: (saved: Parameters<typeof saveTabs>[1]) => boolean;
}

export interface TabSet extends NextTabs {
  /** What the selected tab of the pane last touched counts as watched; null when it cannot be shown. */
  watchedId: string | null;
}

const UPPER_TABS: TabSetConfig = {
  load: () => loadTabs(TABS_KEY),
  save: (saved) => saveTabs(TABS_KEY, saved),
};

/** Once for the page, however many sets of tabs there are. */
let saveFailureSaid = false;

/** Keeps the saved tabs up to date, and says once when the browser does not take them. */
function usePersistedTabs({ load, save }: TabSetConfig) {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const [initial] = useState(load);
  const [state, setState] = useState(initial.state);

  useEffect(() => {
    // Only a change is written: opening the screen alone leaves the saved value as another tab of the browser left it.
    if (state === initial.state || (initial.canSave && save({ state, envelope: initial.envelope })) || saveFailureSaid) return;
    saveFailureSaid = true;
    showToast(t('frame.next.tabs.saveFailed'), { error: true });
  }, [state, initial, save, showToast, t]);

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
    if (readOnly) setState((current) => forgetTitles(current, (tab) => TAB_TITLE_IS_PRIVATE[tab.kind]));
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

/** One set of tabs in panes, kept in the browser where `config` says (the same object at every render). */
export function useTabSet(config: TabSetConfig): TabSet {
  const { t } = useTranslation('workspace');
  const confirm = useConfirm();
  const chats = useChatSessions();
  const readOnly = useIsReadOnly();
  const [state, setState] = usePersistedTabs(config);
  useRenamedServers(state.tabs, setState);
  useForgottenTitles(readOnly, state.tabs, setState);
  const [dirty, setDirty] = useKeySet();
  const [failed, setFailed] = useKeySet();

  const items: TabItem[] = state.tabs.map((tab) => {
    const common = { tab, key: tab.key, dirty: dirty.has(tab.key) };
    if (tab.status === 'unknown') {
      return { ...common, title: tab.title ?? t('workspace:frame.next.tabs.unknownTitle'), icon: { name: 'warning' }, Body: null };
    }
    const kind = kindFor(tab);
    // Not even before it is taken out.
    const title = kind.title(tab.data, readOnly && TAB_TITLE_IS_PRIVATE[tab.kind] ? null : tab.title, { t, chats });
    return { ...common, title, icon: kind.icon(tab.data, title), Body: kind.Body };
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
  const moveTo = useCallback((key: string, side: Side, index?: number) => setState((current) => moveToSide(current, key, side, index)), [setState]);
  const merge = useCallback(() => setState(mergePanes), [setState]);
  const focusPane = useCallback((paneId: string) => setState((current) => focusTabPane(current, paneId)), [setState]);
  const resize = useCallback((splitPath: string, ratio: number) => setState((current) => resizeSplit(current, splitPath, ratio)), [setState]);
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

  // The selected tab of the pane last touched counts as watched (its conversation is not announced); one that cannot be
  // shown does not.
  const activeId = activeKey(state);
  const shown = state.tabs.find((tab) => tab.key === activeId);
  const watchedId = shown?.status === 'ok' && !failed.has(shown.key) ? kindFor(shown).watchedId(shown.data) : null;

  return { items, layout: state.layout, activeId, watchedId, open: open as OpenTab, select, close, move, moveTo, merge, focusPane, resize, setTitle, setData, setDirty, setFailed };
}

/** The tabs of the screen: what they watch and would lose is told to the rest of the app. */
export function useNextTabs(): NextTabs {
  const tabs = useTabSet(UPPER_TABS);
  const { setActiveTabId } = useWorkspaceTargets();
  const unsaved = tabs.items.filter((item) => item.dirty);

  useReportUnsavedNames(unsaved.map((item) => item.title));

  const hasDirty = unsaved.length > 0;
  useEffect(() => {
    if (!hasDirty) return;
    const warn = (event: BeforeUnloadEvent) => {
      event.preventDefault();
      event.returnValue = '';
    };
    window.addEventListener('beforeunload', warn);
    return () => window.removeEventListener('beforeunload', warn);
  }, [hasDirty]);

  const { watchedId } = tabs;
  useEffect(() => { setActiveTabId(watchedId); }, [watchedId, setActiveTabId]);
  useEffect(() => () => setActiveTabId(null), [setActiveTabId]);

  return tabs;
}
