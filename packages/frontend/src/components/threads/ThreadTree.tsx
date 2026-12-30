import { useCallback, useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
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
import { isGlobalPagePath } from '../../paths';
import { useOpenThread } from '../frame/next/useOpenThread';
import { useOpenThreads } from '../frame/next/sidebar/useSidebarLayout';
import { Button } from '../ui/Button';
import { CompactState } from '../ui/EmptyState';
import ThreadMark from './ThreadMark';
import ThreadRow from './ThreadRow';
import { buildThreadTree, chatKey, FIRST_THREADS, MORE_THREADS, rowGroups, threadKey, threadRows, visibleThreads, type ThreadNode, type ThreadRowModel } from './threadList';
import { chatSignals, markSources, mustShow, pickMark, rowSignals, totalSignals, undrawnWaiting } from './threadSignals';
import { useTreeKeys } from './useTreeKeys';
import './threadTree.css';

/** A read shorter than this shows nothing at all. */
const SKELETON_AFTER_MS = 300;
const MORE_KEY = 'more';

function LoadingRows() {
  const { t } = useTranslation('common');
  const [shown, setShown] = useState(false);
  useEffect(() => {
    const timer = setTimeout(() => setShown(true), SKELETON_AFTER_MS);
    return () => clearTimeout(timer);
  }, []);
  if (!shown) return null;
  return (
    <div className="thread-skeleton" role="status">
      <span className="sr-only">{t('states.loading')}</span>
      {[0, 1, 2].map((row) => <div key={row} aria-hidden="true"><span /><span /></div>)}
    </div>
  );
}

/** What is being looked at, from the tab that counts as watched; nothing behind a global page. */
function useViewed(chats: ReturnType<typeof useChatSessions>): { sessionId: number | null; threadId: number | null } {
  const { pathname } = useLocation();
  const { activeTabId, watchedThreadId } = useWorkspaceTargets();
  if (isGlobalPagePath(pathname)) return { sessionId: null, threadId: null };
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

/** The thread list of the new screen's sidebar. `onOpen` is called when something was asked to open. */
export default function ThreadTree({ onOpen }: { onOpen?: () => void }) {
  const { t } = useTranslation(['workspace', 'chat', 'common']);
  const { threads, loaded, complete, stale, error, refresh } = useThreads();
  const chats = useChatSessions();
  const { entries, finishedEntries } = useAgentActivity();
  const { allProjects } = useWorkspaceCatalog();
  const openThread = useOpenThread();
  const { open, setOpen } = useOpenThreads();
  const [limit, setLimit] = useState(FIRST_THREADS);
  const { still, pressed, handlers: stillHandlers } = useHeldStill();
  const [usingKeys, setUsingKeys] = useState(false);
  /** Numbers the times a list left alone had what waited shown. */
  const [rests, setRests] = useState(0);
  /** Numbers the times a pressed row was found gone, so that each is said. */
  const [goneNotice, setGoneNotice] = useState(0);
  const viewed = useViewed(chats);
  /** The rows on screen, and what stands around them, as last drawn. */
  const drawn = useRef({ view: '', keys: new Set<string>(), more: 0, stale: false });
  const tree = useMemo(() => buildThreadTree(threads, chats), [threads, chats]);
  const sources = useMemo(() => markSources(entries, finishedEntries), [entries, finishedEntries]);
  const totals = useMemo(() => new Map(tree.map((node) => [node.thread.id, totalSignals(node, sources)])), [tree, sources]);
  /** Another one whenever there is something new to show. */
  const changed = useMemo(() => ({ tree, sources }), [tree, sources]);
  const stir = useRestingHold(still || usingKeys, changed, pressed, useCallback(() => setRests((n) => n + 1), []));
  const projectNames = useMemo(() => new Map(allProjects.map((project) => [project.id, project.name])), [allProjects]);

  // Asking for more, and a list left alone, lay it out anew; nothing else does while it is held.
  const view = `${limit}:${rests}`;
  const placed = (still || usingKeys) && drawn.current.view === view && drawn.current.keys.size > 0 ? drawn.current.keys : null;
  const isViewed = (node: ThreadNode): boolean => node.thread.id === viewed.threadId
    || node.chats.some((chat) => chat.id === viewed.sessionId)
    || node.children.some(isViewed);
  const shown = visibleThreads(tree, limit, (node) => mustShow(totals.get(node.thread.id)!)
    || isViewed(node)
    || placed?.has(threadKey(node.thread.id)) === true);
  const groups = useKeptPlaces(rowGroups(shown, placed), placed !== null, view);
  const more = placed ? drawn.current.more : tree.length - shown.length;
  const rows = threadRows(groups, open, more > 0 ? 1 : 0);
  const staleShown = placed ? drawn.current.stale : stale;
  // The same for the same input, so it can be noted while drawing.
  drawn.current = { view, keys: new Set(groups.flatMap((group) => group.rows.map((row) => row.key))), more, stale: staleShown };
  const selectedKey = selectedKeyOf(rows, viewed);
  const drawnThreads = new Set(rows.flatMap((row) => (row.kind === 'thread' && !row.gone ? [row.node.thread.id] : [])));
  const isDrawn = (threadId: number) => drawnThreads.has(threadId);
  /** The place of the "more" row: the last of the top level. */
  const moreAt = rows.filter((row) => row.level === 1).length + 1;

  const titleOf = ({ thread }: ThreadNode) => thread.title || `#${thread.id}`;
  const projectOf = (projectId: number | null) =>
    (projectId === null ? t('frame.next.threads.crossProject') : projectNames.get(projectId) ?? '');

  const rowAt = (key: string) => rows.find((row) => row.key === key && !row.gone);
  const sayGone = () => setGoneNotice((n) => n + 1);
  const toggle = (key: string) => {
    const row = rowAt(key);
    if (row?.kind !== 'thread' || !row.expandable) return;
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
    // What was asked for is on its way: the arrows hold the order no longer.
    setUsingKeys(false);
    if (row.kind === 'chat') openThread({ threadId: row.node.thread.id, sessionId: row.chat.id });
    else openThread({ threadId: row.node.thread.id, title: row.node.thread.title || null });
    onOpen?.();
  };
  // A click that landed on something else than what was pressed: what was pressed is done, if it is still there.
  const guard = usePressGuard((_clicked, pressed) => {
    if (pressed === undefined) return;
    const [what, key] = pressed.split('/');
    if (what === 'open') activate(key);
    else if (what === 'more') activate(MORE_KEY);
    else if (rowAt(key)) toggle(key);
    else sayGone();
  });

  const keys = useTreeKeys({
    rows: [
      ...rows.map((row) => ({ key: row.key, level: row.level, expanded: row.kind === 'thread' && row.expandable ? row.expanded : undefined })),
      ...(more > 0 ? [{ key: MORE_KEY, level: 1 }] : []),
    ],
    selectedKey,
    onToggle: toggle,
    onActivate: activate,
    onUsingKeys: setUsingKeys,
  });

  if (!loaded) {
    if (error === null) return <LoadingRows />;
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

  return (
    <div
      className="thread-list"
      {...{ [OWN_GUARD]: true }}
      {...guard.handlers}
      onPointerDownCapture={(event) => {
        guard.handlers.onPointerDownCapture(event);
        stillHandlers.onPointerDownCapture();
      }}
      onPointerEnter={stillHandlers.onPointerEnter}
      onPointerMove={(event) => { if (event.pointerType === 'mouse') stir(); }}
      onPointerLeave={stillHandlers.onPointerLeave}
      onWheel={stillHandlers.onWheel}
    >
      <span className="sr-only" aria-live="polite">
        {goneNotice > 0 && <span key={goneNotice}>{t('frame.next.threads.pressedGone')}</span>}
      </span>
      {staleShown && <p className="thread-list-note" role="status" title={error ?? undefined}>{t('frame.next.threads.stale')}</p>}
      {tree.length === 0 && rows.length === 0 && <p className="thread-list-empty">{t('frame.next.threads.empty')}</p>}
      {rows.length > 0 && (
        <div
          role="tree"
          aria-label={t('frame.next.threads.label')}
          {...keys.treeProps}
          onKeyDown={(event) => {
            keys.treeProps.onKeyDown(event);
            stir();
          }}
        >
          {rows.map((row) => {
            const common = {
              ...keys.itemProps(row.key),
              level: row.level,
              posinset: row.posinset,
              setsize: row.setsize,
              selected: row.key === selectedKey,
              gone: row.gone,
              onClick: () => activate(row.key),
              'data-press': pressValue(row.gone ? 'gone' : 'row', `open/${row.key}`),
            };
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
            const signals = rowSignals(node, sources, isDrawn);
            const showsProject = !parent || parent.thread.projectId !== node.thread.projectId;
            return (
              <ThreadRow
                key={row.key}
                {...common}
                title={titleOf(node)}
                detail={showsProject ? projectOf(node.thread.projectId) : undefined}
                expanded={expandable ? expanded : undefined}
                onToggle={expandable && !gone ? () => toggle(row.key) : undefined}
                togglePress={expandable && !gone ? pressValue('toggle', `toggle/${row.key}`) : undefined}
                working={!gone && pickMark(signals) === 'working'}
                mark={!gone && <ThreadMark signals={signals} />}
              />
            );
          })}
          {more > 0 && (
            <div
              {...keys.itemProps(MORE_KEY)}
              role="treeitem"
              aria-level={1}
              aria-posinset={moreAt}
              aria-setsize={moreAt}
              className="thread-more row-hover"
              data-press={pressValue('more', 'more/')}
              onClick={() => activate(MORE_KEY)}
            >
              <span className="thread-more-label">{t('frame.next.threads.more', { count: more })}</span>
              <ThreadMark signals={undrawnWaiting(tree, sources, isDrawn)} />
            </div>
          )}
        </div>
      )}
    </div>
  );
}
