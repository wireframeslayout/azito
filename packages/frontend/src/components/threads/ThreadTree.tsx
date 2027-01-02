import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState, type ReactNode } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { formatWindowId } from '@azito/shared';
import { useAgentActivity } from '../../hooks/useAgentActivity';
import { useHeldStill } from '../../hooks/useHeldStill';
import { useKeptPlaces } from '../../hooks/useKeptPlaces';
import { OWN_GUARD } from '../../hooks/usePressedTarget';
import { useRestingHold } from '../../hooks/useRestingHold';
import { pressValue, usePressGuard } from '../../hooks/usePressGuard';
import { useChatSessions } from '../../hooks/useChatSessions';
import { useThreads } from '../../hooks/useThreads';
import { useWorkspaceCatalog } from '../../hooks/useWorkspaceCatalog';
import { useWorkspaceTargets } from '../../hooks/useWorkspaceTargets';
import { useWaitingList } from '../actions/useWaitingItems';
import AutomationRowDetail from './AutomationRowDetail';
import { isGlobalPagePath } from '../../paths';
import { useOpenThread } from '../frame/next/useOpenThread';
import { useOpenThreads } from '../frame/next/sidebar/useSidebarLayout';
import { Button } from '../ui/Button';
import { CountPill } from '../ui/CountPill';
import { Icon } from '../ui/Icon';
import { CompactState } from '../ui/EmptyState';
import ThreadListLoading from './ThreadListLoading';
import ThreadMark from './ThreadMark';
import ThreadRow from './ThreadRow';
import ThreadSectionHeading from './ThreadSectionHeading';
import { actionCounts, buildThreadTree, chatKey, FIRST_THREADS, MORE_THREADS, rowGroups, threadKey, threadRows, visibleThreads, type ThreadNode, type ThreadRowModel } from './threadList';
import { chatSignals, markSources, mustShow, pickMark, rowSignals, totalSignals, undrawnWaiting, waitingInAll } from './threadSignals';
import { useThreadRowMenu, type RowTarget } from './useThreadRowMenu';
import { useViewedOpen } from './useViewedOpen';
import { useViewedRun } from './useViewedRun';
import { useTreeKeys } from './useTreeKeys';
import './threadTree.css';

const MORE_KEY = 'more';

/** What a list that covers the tabs is told of the one looked at: covered, they count as watched by nobody. */
export interface ViewedTab {
  watchedId: string | null;
  threadId: number | null;
}

/** What is being looked at, from the tab that counts as watched; nothing behind a global page. */
function useViewed(chats: ReturnType<typeof useChatSessions>, covered: ViewedTab | undefined): { sessionId: number | null; threadId: number | null } {
  const { pathname } = useLocation();
  const targets = useWorkspaceTargets();
  if (isGlobalPagePath(pathname)) return { sessionId: null, threadId: null };
  const activeTabId = covered ? covered.watchedId : targets.activeTabId;
  const watchedThreadId = covered ? covered.threadId : targets.watchedThreadId;
  const sessionId = activeTabId?.startsWith('chat:') ? Number(activeTabId.slice('chat:'.length)) || null : null;
  return { sessionId, threadId: watchedThreadId ?? chats.find((chat) => chat.id === sessionId)?.taskId ?? null };
}

/** The key of the row that stands for what is looked at: its own, or the nearest one above it that is drawn. */
function selectedKeyOf(rows: ThreadRowModel[], { sessionId, threadId }: { sessionId: number | null; threadId: number | null }): string | null {
  const drawn = new Set(rows.map((row) => row.key));
  if (sessionId !== null && drawn.has(chatKey(sessionId))) return chatKey(sessionId);
  if (threadId === null) return null;
  if (drawn.has(threadKey(threadId))) return threadKey(threadId);
  const parent = rows.find((row) => row.kind === 'thread' && row.node.children.some((child) => child.thread.id === threadId));
  return parent?.key ?? null;
}

export type ThreadSectionId = 'threads' | 'automations';

/** The list in two parts that fold, each under its heading. */
export interface ThreadSections {
  isOpen: (section: ThreadSectionId) => boolean;
  toggle: (section: ThreadSectionId) => void;
  /** At the right of the heading of the threads. */
  threadsMenu: ReactNode;
  /** Absent where no automation can be made. */
  onAddAutomation?: () => void;
}

interface ThreadTreeProps {
  /** Given by the list of a narrow screen: headings over the threads and the automations, and rows with no "⋯" to be seen. */
  sections?: ThreadSections;
  /** Called when something was asked to open. */
  onOpen?: () => void;
  /** Where the focus goes when the list that held it has no row left. */
  fallbackFocus?: () => HTMLElement | null;
  /** Only the threads of this project (null: of no project), many of them from the start. Absent: all. */
  projectId?: number | null;
  /** Given by a list that covers the tabs. */
  viewedTab?: ViewedTab;
  /** How many are drawn before "more" is pressed, where there is room for more than the sidebar has. */
  first?: number;
}

/** The thread list of the new screen's sidebar, and of a project's tab. */
export default function ThreadTree({ onOpen, fallbackFocus, projectId, viewedTab, sections, first = projectId === undefined ? FIRST_THREADS : MORE_THREADS }: ThreadTreeProps) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const { threads, loaded, complete, stale, error, refresh } = useThreads();
  const chats = useChatSessions();
  const { entries, finishedEntries } = useAgentActivity();
  const { allProjects } = useWorkspaceCatalog();
  const openThread = useOpenThread();
  const { open, setOpen } = useOpenThreads();
  const waiting = useWaitingList();
  const [limit, setLimit] = useState(first);
  const { still, pressed, handlers: stillHandlers } = useHeldStill();
  const [usingKeys, setUsingKeys] = useState(false);
  /** Numbers the times a list left alone had what waited shown. */
  const [rests, setRests] = useState(0);
  /** Numbers the times a pressed row was found gone, so that each is said. */
  const [goneNotice, setGoneNotice] = useState(0);
  const viewed = useViewed(chats, viewedTab);
  const viewedRun = useViewedRun(viewed.threadId, threads, loaded);
  /** The row whose archiving was chosen, and its place: the focus goes near it once it has left. */
  const leaving = useRef<{ key: string; index: number } | null>(null);
  const rowsRef = useRef<ThreadRowModel[]>([]);
  const openActions = (row: Extract<ThreadRowModel, { kind: 'actions' }>) => {
    setUsingKeys(false);
    openThread({ threadId: row.node.thread.id, title: row.node.thread.title || null, showActions: row.list });
    onOpen?.();
  };
  const openRow = ({ kind, threadId, sessionId, title }: RowTarget) => {
    // What was asked for is on its way: the arrows hold the order no longer.
    setUsingKeys(false);
    openThread(kind === 'chat' ? { threadId, sessionId } : { threadId, title: title || null });
    onOpen?.();
  };
  const menu = useThreadRowMenu({
    onOpen: openRow,
    onChanged: refresh,
    onArchive: ({ key }) => { leaving.current = { key, index: rowsRef.current.findIndex((row) => row.key === key) }; },
  });
  /** The rows on screen, and what stands around them, as last drawn. */
  const drawn = useRef({ view: '', keys: new Set<string>(), more: 0, stale: false });
  const tree = useMemo(() => {
    const all = buildThreadTree(viewedRun ? [...threads, viewedRun] : threads, chats);
    return projectId === undefined ? all : all.filter((node) => node.thread.projectId === projectId);
  }, [threads, viewedRun, chats, projectId]);
  const sources = useMemo(() => markSources(entries, finishedEntries), [entries, finishedEntries]);
  const counts = useMemo(() => actionCounts(tree, waiting?.items ?? []), [tree, waiting]);
  const totals = useMemo(() => new Map(tree.map((node) => [node.thread.id, totalSignals(node, sources)])), [tree, sources]);
  /** Another one whenever there is something new to show. */
  const changed = useMemo(() => ({ tree, sources, counts }), [tree, sources, counts]);
  // An open menu holds the list too, and is not a list left alone.
  const stir = useRestingHold((still || usingKeys) && !menu.isOpen, changed, pressed, useCallback(() => setRests((n) => n + 1), []));
  const projectNames = useMemo(() => new Map(allProjects.map((project) => [project.id, project.name])), [allProjects]);

  // Asking for more, and a list left alone, lay it out anew; nothing else does while it is held.
  const view = `${limit}:${rests}`;
  const placed = (still || usingKeys || menu.isOpen) && drawn.current.view === view && drawn.current.keys.size > 0 ? drawn.current.keys : null;
  const isViewed = (node: ThreadNode): boolean => node.thread.id === viewed.threadId
    || node.chats.some((chat) => chat.id === viewed.sessionId)
    || node.children.some(isViewed);
  // Automations are all drawn: they are few, and are not what "more" is of.
  const threadsListed = tree.filter((node) => !node.thread.automation);
  const threadsShown = visibleThreads(threadsListed, limit, (node) => mustShow(totals.get(node.thread.id)!)
    || isViewed(node)
    || placed?.has(threadKey(node.thread.id)) === true);
  const shown = [...threadsShown, ...tree.filter((node) => node.thread.automation)];
  const groups = useKeptPlaces(rowGroups(shown, placed, counts), placed !== null, view);
  const more = placed ? drawn.current.more : threadsListed.length - threadsShown.length;
  const apart = sections !== undefined;
  const viewedTop = tree.find((node) => node.thread.id === viewed.threadId || node.children.some((child) => child.thread.id === viewed.threadId))?.thread.id ?? null;
  const viewedOpen = useViewedOpen(viewedTop, viewedTop !== null && (counts.get(viewedTop)?.length ?? 0) > 0, placed !== null);
  const rows = threadRows(groups, viewedOpen.opened === null ? open : new Set([...open, viewedOpen.opened]), more > 0 ? 1 : 0, apart);
  rowsRef.current = rows;
  const staleShown = placed ? drawn.current.stale : stale;
  // The same for the same input, so it can be noted while drawing.
  drawn.current = { view, keys: new Set(groups.flatMap((group) => group.rows.map((row) => row.key))), more, stale: staleShown };
  const selectedKey = selectedKeyOf(rows, viewed);
  const drawnThreads = new Set(rows.flatMap((row) => (row.kind === 'thread' && !row.gone ? [row.node.thread.id] : [])));
  const isDrawn = (threadId: number) => drawnThreads.has(threadId);
  /** The open threads whose rows say what waits: they say no number of their own. */
  const saidBelow = new Set(rows.flatMap((row) => (row.kind === 'actions' && !row.gone ? [row.node.thread.id] : [])));
  /** Where the automations begin: after the threads, and after "more" of them. */
  const automationsAt = rows.findIndex((row) => row.kind === 'thread' && row.level === 1 && !!row.node.thread.automation);
  const threadsOpen = sections?.isOpen('threads') !== false;
  const automationsOpen = sections?.isOpen('automations') !== false;
  const threadRowsDrawn = !threadsOpen ? [] : automationsAt < 0 ? rows : rows.slice(0, automationsAt);
  const automationRows = !automationsOpen || automationsAt < 0 ? [] : rows.slice(automationsAt);
  const moreShown = threadsOpen && more > 0;
  const moreAt = threadRowsDrawn.filter((row) => row.level === 1).length + 1;
  const topCount = (apart ? threadRowsDrawn : rows).filter((row) => row.level === 1).length + (moreShown ? 1 : 0);

  const titleOf = ({ thread }: ThreadNode) => thread.title || `#${thread.id}`;
  const projectOf = (projectId: number | null) =>
    (projectId === null ? t('frame.next.threads.crossProject') : projectNames.get(projectId) ?? '');

  const rowAt = (key: string) => rows.find((row) => row.key === key && !row.gone);
  /** A row of what waits stands for no thread or conversation of its own: it has no menu. */
  const targetOf = (row: Exclude<ThreadRowModel, { kind: 'actions' }>): RowTarget => (row.kind === 'chat'
    ? {
      key: row.key, kind: 'chat', threadId: row.node.thread.id, sessionId: row.chat.id,
      title: row.chat.title ?? t('chat:untitled', { number: row.chat.number }), batch: null,
    }
    : { key: row.key, kind: 'thread', threadId: row.node.thread.id, title: row.node.thread.title, batch: row.node.thread.batch });
  const sayGone = () => setGoneNotice((n) => n + 1);
  const toggle = (key: string) => {
    const row = rowAt(key);
    if (row?.kind !== 'thread' || !row.expandable) return;
    viewedOpen.toggled(row.node.thread.id, !row.expanded);
    setOpen(row.node.thread.id, !row.expanded, complete ? new Set(threads.map((thread) => thread.id)) : null);
  };
  const activate = (key: string) => {
    if (key === MORE_KEY) {
      setLimit((now) => now + MORE_THREADS);
      return;
    }
    const row = rowAt(key);
    if (!row) {
      sayGone();
      return;
    }
    if (row.kind === 'actions') openActions(row);
    else openRow(targetOf(row));
  };
  const showMenu = (key: string, anchor: HTMLElement) => {
    // "More" is no thread.
    if (key === MORE_KEY) return;
    const row = rowAt(key);
    if (!row) sayGone();
    else if (row.kind !== 'actions') menu.openUnder(targetOf(row), anchor);
  };
  // A click that landed on something else than what was pressed: what was pressed is done, if it is still there.
  const guard = usePressGuard((_clicked, pressed) => {
    if (pressed === undefined) return;
    const [what, key] = pressed.split('/');
    if (what === 'section') sections?.toggle(key as ThreadSectionId);
    else if (what === 'add') sections?.onAddAutomation?.();
    else if (what === 'open') activate(key);
    else if (what === 'more') activate(MORE_KEY);
    else if (what === 'menu') showMenu(key, keysOf(key).elementOf(key)!);
    else if (rowAt(key)) toggle(key);
    else sayGone();
  });

  const keyRow = (row: ThreadRowModel) => ({
    key: row.key, level: row.level, gone: row.gone, expanded: row.kind === 'thread' && row.expandable ? row.expanded : undefined,
  });
  const threadKeyRows = [...threadRowsDrawn.map(keyRow), ...(moreShown ? [{ key: MORE_KEY, level: 1 }] : [])];
  const keyOptions = { selectedKey, onToggle: toggle, onActivate: activate, onUsingKeys: setUsingKeys, onMenu: showMenu };
  // Two trees where the list is in two parts, each with a tab stop of its own.
  const keys = useTreeKeys({ ...keyOptions, rows: apart ? threadKeyRows : [...threadKeyRows, ...automationRows.map(keyRow)] });
  const automationKeys = useTreeKeys({ ...keyOptions, rows: apart ? automationRows.map(keyRow) : [] });
  const keysOf = (key: string) => (apart && automationRows.some((row) => row.key === key) ? automationKeys : keys);

  // The focus was not on the row when it left (a confirmation had it), and fell on the page.
  useEffect(() => {
    const left = leaving.current;
    if (!left || rows.some((row) => row.key === left.key && !row.gone)) return;
    leaving.current = null;
    if (document.activeElement !== document.body) return;
    const inAutomations = apart && left.index >= threadRowsDrawn.length && automationRows.length > 0;
    const focused = inAutomations ? automationKeys.focusNear(left.index - threadRowsDrawn.length) : keys.focusNear(left.index);
    if (!focused) fallbackFocus?.()?.focus();
  });

  const drawRow = (row: ThreadRowModel) => {
    const common = {
      ...keysOf(row.key).itemProps(row.key),
      quietMenu: apart,
      ...(row.gone || row.kind === 'actions' ? {} : {
        ...menu.rowProps(targetOf(row)),
        onMenu: (anchor: HTMLElement) => showMenu(row.key, anchor),
        menuPress: pressValue('menu', `menu/${row.key}`),
      }),
      level: row.level,
      posinset: row.posinset,
      setsize: row.setsize,
      selected: row.key === selectedKey,
      gone: row.gone,
      onClick: () => activate(row.key),
      'data-press': pressValue(row.gone ? 'gone' : 'row', `open/${row.key}`),
    };
    if (row.kind === 'actions') {
      return (
        <ThreadRow
          key={row.key}
          {...common}
          title={t(`actions.kind.${row.list}Unknown`)}
          icon={<span className="thread-row-waiting" aria-hidden="true"><Icon name={row.list === 'confirm' ? 'question' : 'tasks'} size={14} /></span>}
          mark={!row.gone && <CountPill count={row.count} />}
        />
      );
    }
    if (row.kind === 'chat') {
      const signals = chatSignals(row.chat, sources);
      return (
        <ThreadRow
          key={row.key}
          {...common}
          title={row.chat.title ?? t('chat:untitled', { number: row.chat.number })}
          meta={(
            <span className="thread-row-meta">
              {formatWindowId(row.chat.number)}
              {row.chat.owner === 'cli' && <span className="thread-row-cli">CLI</span>}
            </span>
          )}
          working={!row.gone && pickMark(signals) === 'working'}
          mark={!row.gone && <ThreadMark signals={signals} />}
        />
      );
    }
    const { node, parent, expandable, expanded, gone } = row;
    const own = rowSignals(node, sources, isDrawn);
    const signals = saidBelow.has(node.thread.id) ? { ...own, mine: 0 } : own;
    // The list of one project does not repeat its name on each row.
    const showsProject = node.thread.projectId !== (parent ? parent.thread.projectId : projectId);
    return (
      <ThreadRow
        key={row.key}
        {...common}
        title={titleOf(node)}
        detail={node.thread.automation
          ? <AutomationRowDetail project={showsProject ? projectOf(node.thread.projectId) : null} automation={node.thread.automation} />
          : showsProject ? projectOf(node.thread.projectId) : undefined}
        expanded={expandable ? expanded : undefined}
        onToggle={expandable && !gone ? () => toggle(row.key) : undefined}
        togglePress={expandable && !gone ? pressValue('toggle', `toggle/${row.key}`) : undefined}
        working={!gone && pickMark(signals) === 'working'}
        mark={!gone && <ThreadMark signals={signals} />}
      />
    );
  };

  if (!loaded) {
    if (error === null) return <ThreadListLoading />;
    return (
      <CompactState
        icon="warning"
        tone="danger"
        title={t('frame.next.threads.failed')}
        description={error}
        action={<Button size="sm" onClick={refresh}>{t('common:actions.retry')}</Button>}
      />
    );
  }

  const moreRow = moreShown && (
    <div
      {...keys.itemProps(MORE_KEY)}
      role="treeitem"
      aria-level={1}
      aria-posinset={moreAt}
      aria-setsize={topCount}
      className="thread-more row-hover"
      data-press={pressValue('more', 'more/')}
      onClick={() => activate(MORE_KEY)}
    >
      <span className="thread-more-label">{t('frame.next.threads.more', { count: more })}</span>
      <ThreadMark signals={undrawnWaiting(tree, sources, isDrawn)} />
    </div>
  );
  const treeOf = (label: string, { treeProps }: typeof keys, children: ReactNode) => (
    <div
      role="tree"
      aria-label={label}
      {...treeProps}
      onKeyDown={(event) => {
        treeProps.onKeyDown(event);
        stir();
      }}
    >
      {children}
    </div>
  );

  return (
    <>
      {menu.notice}
      <div
        className="thread-list"
        {...{ [OWN_GUARD]: true }}
        {...guard.handlers}
        onPointerDownCapture={(event) => {
          guard.handlers.onPointerDownCapture(event);
          stillHandlers.onPointerDownCapture();
        }}
        onPointerEnter={stillHandlers.onPointerEnter}
        onPointerMove={(event) => {
          stillHandlers.onPointerMove(event);
          if (event.pointerType === 'mouse') stir();
        }}
        onPointerLeave={stillHandlers.onPointerLeave}
        onWheel={stillHandlers.onWheel}
      >
        <span className="sr-only" aria-live="polite">
          {goneNotice > 0 && <span key={goneNotice}>{t('frame.next.threads.pressedGone')}</span>}
        </span>
        {staleShown && <p className="thread-list-note" role="status" title={error ?? undefined}>{t('frame.next.threads.stale')}</p>}
        {!sections && tree.length === 0 && rows.length === 0 && <p className="thread-list-empty">{t('frame.next.threads.empty')}</p>}
        {sections ? (
          <>
            <ThreadSectionHeading
              section="threads"
              label={t('frame.next.threads.label')}
              open={threadsOpen}
              onToggle={() => sections.toggle('threads')}
              signals={waitingInAll(tree.filter((node) => !node.thread.automation), sources)}
            >
              {sections.threadsMenu}
            </ThreadSectionHeading>
            {threadsOpen && (threadsListed.length === 0
              ? <p className="thread-list-empty">{t('frame.next.threads.empty')}</p>
              : treeOf(t('frame.next.threads.label'), keys, <>{threadRowsDrawn.map(drawRow)}{moreRow}</>))}
            <ThreadSectionHeading
              section="automations"
              label={t('frame.next.threads.automations')}
              open={automationsOpen}
              onToggle={() => sections.toggle('automations')}
              signals={waitingInAll(tree.filter((node) => node.thread.automation), sources)}
            >
              {sections.onAddAutomation && (
                <button
                  type="button"
                  className="icon-btn"
                  aria-label={t('frame.next.threads.addAutomation')}
                  title={t('frame.next.threads.addAutomation')}
                  data-press={pressValue('add', 'add/automations')}
                  onClick={sections.onAddAutomation}
                >
                  <Icon name="plus" size={16} />
                </button>
              )}
            </ThreadSectionHeading>
            {automationsOpen && (automationRows.length === 0
              ? <p className="thread-list-empty">{t('frame.next.threads.noAutomations')}</p>
              : treeOf(t('frame.next.threads.automations'), automationKeys, automationRows.map(drawRow)))}
          </>
        ) : rows.length > 0 && treeOf(t('frame.next.threads.label'), keys, (
          <>
            {threadRowsDrawn.map(drawRow)}
            {moreRow}
            {automationRows.length > 0 && (
              <div role="presentation" className="thread-group-heading">
                {t('frame.next.threads.automations')}
                <ThreadMark signals={waitingInAll(tree.filter((node) => node.thread.automation), sources)} />
              </div>
            )}
            {automationRows.map(drawRow)}
          </>
        ))}
      </div>
      {menu.overlays}
    </>
  );
}
