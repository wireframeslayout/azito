import { useCallback, useEffect, useRef, useState, type ComponentType } from 'react';
import { useTranslation } from 'react-i18next';
import { useIsReadOnly } from '../../../../hooks/useAuthSelf';
import { useChatSessions } from '../../../../hooks/useChatSessions';
import { useWaitingList } from '../../../actions/useWaitingItems';
import { useConfirm } from '../../../../hooks/useConfirm';
import { useServerStatuses } from '../../../../hooks/useServerStatuses';
import { useThreads } from '../../../../hooks/useThreads';
import { useToast } from '../../../../hooks/useToast';
import { useWorkspaceCatalog } from '../../../../hooks/useWorkspaceCatalog';
import { useWorkspaceTargets } from '../../../../hooks/useWorkspaceTargets';
import type { IconName } from '../../../ui/Icon';
import { listNames, useReportUnsavedNames } from '../../unsavedWork';
import { publishTabs, setServerAliases, withdrawTabs } from './openTabs';
import { publishActiveTab } from '../mobile/activeTabStore';
import { closeDirtyQuestion, kindFor, TAB_KINDS, projectTabKey } from './tabKinds';
import { TAB_TITLE_IS_PRIVATE } from './tabKindsPrivacy';
import { fits, type Size } from './paneView';
import { UPPER_RULES, type TabRules } from './tabRules';
import { activeKey, closeTab, focusPane as focusTabPane, forgetTitles, mergePanes, moveTab, moveToPane, moveToSide, neighborPane, offerTab, openTab, openTabBeside, replaceTab, resizeSplit, selectTab, setTabData, setTabTitle, splitWith, type Side } from './tabsState';
import { renameServers } from './tabsRename';
import { loadTabs, saveTabs, TABS_KEY } from './tabsStorage';
import { findPane, findPaneByTab, listPanes, splitPane } from '../../../../hooks/paneLayoutTree';
import type { KnownTab, RemoveThrough, NextTab, OpenPlace, OpenTab, TabBodyProps, TabData, TabKind, TabKindName, TabsLayout, TabsState } from './tabTypes';
import { PROJECT_DELETED_EVENT } from '../../../../lib/projectsChanged';

/** A tab with what the tab bar and the content show of it. */
export interface TabItem {
  tab: NextTab;
  key: string;
  title: string;
  /** What its tab says on hover, where that is more than its name. */
  tooltip?: string;
  icon: { name: IconName; color?: string };
  dirty: boolean;
  /** What would be lost with the tab, by name; empty when nothing. */
  unsaved: readonly string[];
  closable: boolean;
  /** What the menu calls its second way to close; null without one. */
  endLabel: string | null;
  /** Its content does without the row of tabs, on a narrow screen. */
  hidesRow: boolean;
  /** Draws the content; null for a tab this version cannot read. */
  Body: ComponentType<TabBodyProps<KnownTab['data']>> | null;
}

export interface NextTabs {
  /** Left to right. */
  items: TabItem[];
  layout: TabsLayout;
  /** The selected tab of the pane last touched. */
  activeId: string | null;
  /** The ways the panes may be split. */
  dirs: TabRules['dirs'];
  open: OpenTab;
  /** Whether a tab opened there would be put there. */
  canOpen: (place: 'here' | 'right') => boolean;
  /** Puts another tab where the tab `key` is. */
  replace: <K extends TabKindName>(key: string, kind: K, data: TabData[K], title?: string | null) => void;
  select: (key: string) => void;
  /** `through`: what takes the tab away once it may go, where something is to be done first. */
  close: (key: string, through?: RemoveThrough) => void;
  /** Closes those of `keys` that can be closed, asking once for all that is unsaved, and selects `keep`. */
  closeOthers: (keep: string, keys: readonly string[], through: RemoveThrough) => void;
  /** Closes the tab and ends what it shows (`TabKind.end`), once asked. */
  end: (key: string) => void;
  /** Reorders within the pane of the tab. */
  move: (key: string, toIndex: number) => void;
  /** To the pane on that side, or a new one. */
  moveTo: (key: string, side: Side) => void;
  canMove: (key: string, side: Side) => boolean;
  moveToPane: (key: string, paneId: string, index?: number) => void;
  /** Splits the pane on that side, with the tab in the new one. */
  split: (key: string, paneId: string, side: Side) => void;
  canSplit: (key: string, paneId: string, side: Side) => boolean;
  /** The size the panes are drawn in, which says what fits. */
  measured: (size: Size | null) => void;
  merge: () => void;
  focusPane: (paneId: string) => void;
  resize: (splitPath: string, ratio: number) => void;
  setTitle: (key: string, title: string) => void;
  setData: (key: string, data: TabData[TabKindName]) => void;
  setDirty: (key: string, dirty: boolean, names?: readonly string[]) => void;
  setHidesRow: (key: string, hides: boolean) => void;
  setWatched: (key: string, id: string | null) => void;
  /** A tab whose content could not be drawn: the person does not see it. */
  setFailed: (key: string, failed: boolean) => void;
}

/** What differs between the screen's tabs and the tabs inside one of them. */
export interface TabSetConfig {
  rules: TabRules;
  /** Where the set is saved, which also names it among the open ones (`openTabs`). */
  storageKey: string;
  load: () => ReturnType<typeof loadTabs>;
  /** False when the browser did not take it. */
  save: (saved: Parameters<typeof saveTabs>[1]) => boolean;
}

export interface TabSet extends NextTabs {
  open: OpenTab<OpenPlace>;
  canOpen: (place: OpenPlace) => boolean;
  /**
   * Adds a tab to the right of the tab `anchor` with no one taken away from what they look at (`offerTab`). `split` false: no
   * pane is made for it.
   */
  offer: <K extends TabKindName>(kind: K, data: TabData[K], anchor: string, split: boolean) => void;
  /** What the selected tab of the pane last touched counts as watched; null when it cannot be shown. */
  watchedId: string | null;
}

const UPPER_TABS: TabSetConfig = {
  rules: UPPER_RULES,
  storageKey: TABS_KEY,
  load: () => loadTabs(TABS_KEY),
  save: (saved) => saveTabs(TABS_KEY, saved),
};

/** Once for the page, however many sets of tabs there are. */
let saveFailureSaid = false;

/** Keeps the saved tabs up to date, and says once when the browser does not take them. */
function usePersistedTabs({ load, save }: Pick<TabSetConfig, 'load' | 'save'>) {
  const { t } = useTranslation('workspace');
  const { showToast } = useToast();
  const [initial] = useState(load);
  const [state, setState] = useState(initial.state);

  useEffect(() => {
    // Only a change is written: opening the screen alone leaves the saved value as another tab of the browser left it.
    // Numbers just given are a change: the history names the tabs by them after a reload too.
    if ((state === initial.state && !initial.renumbered) || (initial.canSave && save({ state, envelope: initial.envelope })) || saveFailureSaid) return;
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
    setServerAliases(aliases);
    if (aliases.size > 0) setState((current) => renameServers(current, aliases));
  }, [servers, serversLoaded, tabs, setState]);
}

/** A `read` device keeps no name made from what was said: they are written back when the thing can be read again. */
function useForgottenTitles(readOnly: boolean, tabs: TabsState['tabs'], setState: (update: (current: TabsState) => TabsState) => void): void {
  useEffect(() => {
    if (readOnly) setState((current) => forgetTitles(current, (tab) => TAB_TITLE_IS_PRIVATE[tab.kind]));
  }, [readOnly, tabs, setState]);
}

/** Values by tab key, with a stable way of putting one in or (with `undefined`) taking it out. */
function useKeyMap<V>(): [ReadonlyMap<string, V>, (key: string, value: V | undefined) => void] {
  const [map, setMap] = useState<ReadonlyMap<string, V>>(() => new Map());
  const set = useCallback((key: string, value: V | undefined) => {
    setMap((current) => {
      if (JSON.stringify(current.get(key)) === JSON.stringify(value)) return current;
      const next = new Map(current);
      if (value === undefined) next.delete(key);
      else next.set(key, value);
      return next;
    });
  }, []);
  return [map, set];
}

const SIDE_OF: Record<Exclude<OpenPlace, 'here'>, Side> = { right: 'right', down: 'bottom' };

/** One set of tabs in panes, kept in the browser where `config` says (the same object at every render). */
export function useTabSet(config: TabSetConfig): TabSet {
  const { t } = useTranslation('workspace');
  const confirm = useConfirm();
  const { showToast } = useToast();
  const chats = useChatSessions();
  const { threads } = useThreads();
  const { allProjects: projects } = useWorkspaceCatalog();
  const readOnly = useIsReadOnly();
  const waiting = useWaitingList();
  const [state, setState] = usePersistedTabs(config);
  useRenamedServers(state.tabs, setState);
  const { storageKey } = config;
  useEffect(() => () => withdrawTabs(storageKey), [storageKey]);
  useForgottenTitles(readOnly, state.tabs, setState);
  // Null: what is unsaved goes by the tab's own title.
  const [dirty, putDirty] = useKeyMap<readonly string[] | null>();
  const [failed, putFailed] = useKeyMap<true>();
  const [watched, putWatched] = useKeyMap<string>();
  const [rowless, putRowless] = useKeyMap<true>();
  const setHidesRow = useCallback((key: string, hides: boolean) => putRowless(key, hides || undefined), [putRowless]);
  const setDirty = useCallback((key: string, isDirty: boolean, names?: readonly string[]) => putDirty(key, isDirty ? names ?? null : undefined), [putDirty]);
  const setFailed = useCallback((key: string, hasFailed: boolean) => putFailed(key, hasFailed || undefined), [putFailed]);
  const setWatched = useCallback((key: string, id: string | null) => putWatched(key, id ?? undefined), [putWatched]);

  // A tab not drawn yet hears of a new name only from a list, which an archived thread or a deleted project leaves.
  const followNames = (list: 'threads' | 'projects') => {
    if (readOnly) return;
    setState((current) => current.tabs.reduce((next, tab) => {
      if (tab.status !== 'ok') return next;
      const { listed } = kindFor(tab);
      const name = listed?.in === list ? listed.name(tab.data, { t, chats, threads, projects, waiting }) : null;
      return name === null ? next : setTabTitle(next, tab.key, name);
    }, current));
  };
  // Each only when its own list is read anew: what a tab has drawn since may be newer than the list.
  /* eslint-disable react-hooks/exhaustive-deps */
  useEffect(() => followNames('threads'), [threads, readOnly]);
  useEffect(() => followNames('projects'), [projects, readOnly]);
  /* eslint-enable react-hooks/exhaustive-deps */

  const items: TabItem[] = state.tabs.map((tab) => {
    const describe = (title: string) => ({
      tab,
      key: tab.key,
      title,
      dirty: dirty.has(tab.key),
      hidesRow: rowless.has(tab.key),
      unsaved: dirty.has(tab.key) ? dirty.get(tab.key) ?? [title] : [],
    });
    if (tab.status === 'unknown') {
      return { ...describe(tab.title ?? t('workspace:frame.next.tabs.unknownTitle')), closable: true, endLabel: null, icon: { name: 'warning' }, Body: null };
    }
    const kind = kindFor(tab);
    // Not even before it is taken out.
    const title = kind.title(tab.data, readOnly && TAB_TITLE_IS_PRIVATE[tab.kind] ? null : tab.title, { t, chats, threads, projects, waiting });
    return { ...describe(title), closable: kind.closable, endLabel: readOnly ? null : kind.end?.label(t) ?? null, icon: kind.icon(tab.data, title), Body: kind.Body };
  });

  const itemsRef = useRef(items);
  itemsRef.current = items;
  const stateRef = useRef(state);
  stateRef.current = state;
  const sizeRef = useRef<Size | null>(null);
  const asking = useRef(false);
  const { maxPanes } = config.rules;

  const measured = useCallback((size: Size | null) => { sizeRef.current = size; }, []);
  const splitTo = useCallback((current: TabsState, key: string, paneId: string, side: Side): TabsState | null => {
    const next = splitWith(current, key, paneId, side, maxPanes);
    return next && fits(next.layout.root, sizeRef.current) ? next : null;
  }, [maxPanes]);
  const canOpen = useCallback((place: OpenPlace): boolean => {
    if (place === 'here') return true;
    const { root, focusedPaneId } = stateRef.current.layout;
    const side = SIDE_OF[place];
    if (neighborPane(root, focusedPaneId, side)) return true;
    // A pane with nothing in it would be left behind.
    if (listPanes(root).length >= maxPanes || findPane(root, focusedPaneId)!.tabIds.length === 0) return false;
    return fits(splitPane(root, focusedPaneId, side, null, null), sizeRef.current);
  }, [maxPanes]);
  const canSplit = useCallback((key: string, paneId: string, side: Side) => splitTo(stateRef.current, key, paneId, side) !== null, [splitTo]);
  // Left and up only go to a pane that is there; right and down may make one.
  const canMove = useCallback((key: string, side: Side): boolean => {
    const from = findPaneByTab(stateRef.current.layout.root, key);
    if (!from) return false;
    if (neighborPane(stateRef.current.layout.root, from.id, side)) return true;
    return (side === 'right' || side === 'bottom') && canSplit(key, from.id, side);
  }, [canSplit]);

  const open = useCallback(<K extends TabKindName>(kind: K, data: TabData[K], title: string | null = null, place: OpenPlace = 'here') => {
    const key = (TAB_KINDS[kind] as TabKind<TabData[K]>).idOf(data);
    // Where it cannot be put as asked, it goes to the pane last touched.
    const side = place !== 'here' && canOpen(place) ? SIDE_OF[place] : undefined;
    const tab = { key, kind, data, title };
    setState((current) => (side ? openTabBeside(current, tab, side, maxPanes) : openTab(current, tab)));
  }, [canOpen, maxPanes, setState]);
  const offer = useCallback(<K extends TabKindName>(kind: K, data: TabData[K], anchor: string, split: boolean) => {
    const key = (TAB_KINDS[kind] as TabKind<TabData[K]>).idOf(data);
    setState((current) => offerTab(current, { key, kind, data, title: null }, anchor, split ? maxPanes : 1));
  }, [maxPanes, setState]);
  // A tab that cannot be closed, or holds an edit, is not put out of its place without being asked: the other opens beside it.
  const replace = useCallback(<K extends TabKindName>(replaced: string, kind: K, data: TabData[K], title: string | null = null) => {
    const item = itemsRef.current.find((i) => i.key === replaced);
    if (!item?.closable || item.dirty) {
      open(kind, data, title);
      return;
    }
    const key = (TAB_KINDS[kind] as TabKind<TabData[K]>).idOf(data);
    setState((current) => replaceTab(current, replaced, { key, kind, data, title }));
  }, [open, setState]);
  const select = useCallback((key: string) => setState((current) => selectTab(current, key)), [setState]);
  useEffect(() => publishTabs(storageKey, { state, select }), [storageKey, state, select]);
  const move = useCallback((key: string, toIndex: number) => setState((current) => moveTab(current, key, toIndex)), [setState]);
  const moveTo = useCallback((key: string, side: Side) => setState((current) => moveToSide(current, key, side, undefined, maxPanes)), [maxPanes, setState]);
  const toPane = useCallback((key: string, paneId: string, index?: number) => setState((current) => moveToPane(current, key, paneId, index)), [setState]);
  const split = useCallback((key: string, paneId: string, side: Side) => setState((current) => splitTo(current, key, paneId, side) ?? current), [splitTo, setState]);
  const merge = useCallback(() => setState(mergePanes), [setState]);
  const focusPane = useCallback((paneId: string) => setState((current) => focusTabPane(current, paneId)), [setState]);
  const resize = useCallback((splitPath: string, ratio: number) => setState((current) => resizeSplit(current, splitPath, ratio)), [setState]);
  const setTitle = useCallback((key: string, title: string) => setState((current) => setTabTitle(current, key, title)), [setState]);
  const setData = useCallback((key: string, data: TabData[TabKindName]) => setState((current) => setTabData(current, key, data)), [setState]);
  const remove = useCallback((key: string) => {
    setState((current) => closeTab(current, key));
    setDirty(key, false);
  }, [setDirty, setState]);
  const close = useCallback((key: string, through: RemoveThrough = (removeNow) => removeNow()) => {
    const item = itemsRef.current.find((i) => i.key === key);
    if (!item?.closable || asking.current) return;
    const question = item.tab.status === 'ok'
      ? kindFor(item.tab).closeConfirm({ dirty: item.dirty, name: item.dirty ? listNames(item.unsaved, t) : item.title, t })
      : null;
    if (!question) {
      through(() => remove(key));
      return;
    }
    asking.current = true;
    void confirm({ ...question, danger: true })
      .then((ok) => { if (ok) through(() => remove(key)); })
      .finally(() => { asking.current = false; });
  }, [confirm, remove, t]);
  const closeOthers = useCallback((keep: string, keys: readonly string[], through: RemoveThrough) => {
    const closing = itemsRef.current.filter((i) => keys.includes(i.key) && i.closable);
    if (asking.current || closing.length === 0) return;
    const removeAll = () => {
      setState((current) => selectTab(closing.reduce((next, item) => closeTab(next, item.key), current), keep));
      closing.forEach((item) => setDirty(item.key, false));
    };
    const unsaved = closing.flatMap((item) => item.unsaved);
    if (unsaved.length === 0) {
      through(removeAll);
      return;
    }
    asking.current = true;
    void confirm({ ...closeDirtyQuestion(listNames(unsaved, t), t), danger: true })
      .then((ok) => { if (ok) through(removeAll); })
      .finally(() => { asking.current = false; });
  }, [confirm, setDirty, setState, t]);
  const end = useCallback((key: string) => {
    const tab = itemsRef.current.find((i) => i.key === key)?.tab;
    if (tab?.status !== 'ok' || asking.current) return;
    const ending = kindFor(tab).end;
    if (!ending) return;
    // What the tab showed when this was pressed, whatever becomes of the tab while the question stands.
    const { data } = tab;
    asking.current = true;
    void confirm({ ...ending.confirm(t), danger: true })
      .then((ok) => {
        if (!ok) return;
        remove(key);
        void ending.run(data, t).then((failure) => { if (failure !== null) showToast(failure, { error: true }); });
      })
      .finally(() => { asking.current = false; });
  }, [confirm, remove, showToast, t]);

  // The selected tab of the pane last touched counts as watched (its conversation is not announced); one that cannot be
  // shown does not.
  const activeId = activeKey(state);
  const shown = state.tabs.find((tab) => tab.key === activeId);
  const watchedId = shown?.status === 'ok' && !failed.has(shown.key) ? watched.get(shown.key) ?? kindFor(shown).watchedId(shown.data) : null;

  return {
    items, layout: state.layout, dirs: config.rules.dirs, activeId, watchedId, open: open as OpenTab<OpenPlace>, canOpen, offer, replace, select, close, closeOthers, end, move,
    moveTo, canMove, moveToPane: toPane, split, canSplit, measured, merge, focusPane, resize, setTitle, setData, setDirty, setHidesRow, setWatched, setFailed,
  };
}

/**
 * The tabs of the screen: what they watch and would lose is told to the rest of the app. `covered`: a global page stands
 * over them, so none of them is being looked at.
 */
export function useNextTabs(covered: boolean): NextTabs {
  const tabs = useTabSet(UPPER_TABS);
  const { setActiveTabId, setWatchedThreadId } = useWorkspaceTargets();
  const unsaved = tabs.items.flatMap((item) => item.unsaved);

  useReportUnsavedNames(unsaved);

  // The tab of a deleted project is closed as by hand: one with something unsaved asks first.
  const { close } = tabs;
  useEffect(() => {
    const closeProject = (event: Event) => close(projectTabKey((event as CustomEvent<number>).detail));
    window.addEventListener(PROJECT_DELETED_EVENT, closeProject);
    return () => window.removeEventListener(PROJECT_DELETED_EVENT, closeProject);
  }, [close]);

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
  const shown = tabs.items.find((item) => item.key === tabs.activeId)?.tab;
  // The thread in front is watched whole, whichever of the tabs inside it was touched last.
  const threadId = watchedId !== null && shown?.status === 'ok' ? kindFor(shown).threadOf(shown.data) : null;
  const shownThreadId = covered ? null : threadId;
  const shownKind = shown?.status === 'ok' ? shown.kind : null;
  const tabCount = tabs.items.length;
  const ownBack = tabs.items.find((item) => item.key === tabs.activeId)?.hidesRow ?? false;
  const front = covered ? undefined : tabs.items.find((item) => item.key === tabs.activeId);
  const viewing = front ? { title: front.title, icon: front.icon } : null;
  // The picture is a new object at every render: what it is made of is what changes.
  useEffect(() => { publishActiveTab({ tabCount, kind: shownKind, watchedId, threadId, ownBack, viewing }); },
    [tabCount, shownKind, watchedId, threadId, ownBack, viewing?.title, viewing?.icon.name, viewing?.icon.color]);
  useEffect(() => () => publishActiveTab(null), []);
  useEffect(() => { setActiveTabId(covered ? null : watchedId); }, [covered, watchedId, setActiveTabId]);
  useEffect(() => { setWatchedThreadId(shownThreadId); }, [shownThreadId, setWatchedThreadId]);
  useEffect(() => () => setActiveTabId(null), [setActiveTabId]);
  useEffect(() => () => setWatchedThreadId(null), [setWatchedThreadId]);

  return tabs;
}
