import { useEffect, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { formatWindowId } from '@azito/shared';
import { useAgentActivity } from '../../hooks/useAgentActivity';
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
import { buildThreadTree, chatKey, FIRST_THREADS, MORE_THREADS, threadKey, threadRows, visibleThreads, type ThreadNode, type ThreadRowModel } from './threadList';
import { chatSignals, markSources, mustShow, ownSignals, pickMark, totalSignals } from './threadMark';
import { useTreeKeys } from './useTreeKeys';
import './threadTree.css';

/** A read shorter than this shows nothing at all. */
export const SKELETON_AFTER_MS = 300;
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
  const [pointed, setPointed] = useState(false);
  const viewed = useViewed(chats);
  /** The place of each row as it was last drawn. */
  const drawnOrder = useRef(new Map<string, number>());
  const usingKeysRef = useRef(false);

  const tree = useMemo(() => buildThreadTree(threads, chats), [threads, chats]);
  const sources = useMemo(() => markSources(entries, finishedEntries), [entries, finishedEntries]);
  const totals = useMemo(() => new Map(tree.map((node) => [node.thread.id, totalSignals(node, sources)])), [tree, sources]);
  const projectNames = useMemo(() => new Map(allProjects.map((project) => [project.id, project.name])), [allProjects]);

  const holding = pointed || usingKeysRef.current;
  const held = holding ? drawnOrder.current : null;
  const isViewed = (node: ThreadNode): boolean => node.thread.id === viewed.threadId
    || node.chats.some((chat) => chat.id === viewed.sessionId)
    || node.children.some(isViewed);
  const shown = visibleThreads(tree, limit, (node) => mustShow(totals.get(node.thread.id)!)
    || isViewed(node)
    || held?.has(threadKey(node.thread.id)) === true);
  const rows = threadRows(shown, open, held);
  const hidden = tree.length - shown.length;
  const selectedKey = selectedKeyOf(rows, viewed);

  const titleOf = ({ thread }: ThreadNode) => thread.title || `#${thread.id}`;
  const projectOf = (projectId: number | null) =>
    (projectId === null ? t('frame.next.threads.crossProject') : projectNames.get(projectId) ?? '');

  const toggle = (key: string) => {
    const row = rows.find((r) => r.key === key);
    if (row?.kind !== 'thread') return;
    setOpen(row.node.thread.id, !row.expanded, complete ? new Set(threads.map((thread) => thread.id)) : null);
  };
  const activate = (key: string) => {
    if (key === MORE_KEY) {
      setLimit((now) => now + MORE_THREADS);
      return;
    }
    const row = rows.find((r) => r.key === key);
    if (!row) return;
    if (row.kind === 'chat') openThread({ threadId: row.node.thread.id, sessionId: row.chat.id });
    else openThread({ threadId: row.node.thread.id, title: row.node.thread.title || null });
    onOpen?.();
  };

  const keys = useTreeKeys({
    rows: [
      ...rows.map((row) => ({ key: row.key, level: row.level, expanded: row.kind === 'thread' && row.expandable ? row.expanded : undefined })),
      ...(hidden > 0 ? [{ key: MORE_KEY, level: 1 }] : []),
    ],
    selectedKey,
    onToggle: toggle,
    onActivate: activate,
  });
  usingKeysRef.current = keys.usingKeys;
  useLayoutEffect(() => { drawnOrder.current = new Map(rows.map((row, index) => [row.key, index])); });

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
    <div className="thread-list">
      {stale && <p className="thread-list-note" role="status" title={error ?? undefined}>{t('frame.next.threads.stale')}</p>}
      {tree.length === 0 && <p className="thread-list-empty">{t('frame.next.threads.empty')}</p>}
      {tree.length > 0 && (
        <div
          role="tree"
          aria-label={t('frame.next.threads.label')}
          {...keys.treeProps}
          onPointerEnter={() => setPointed(true)}
          onPointerLeave={() => setPointed(false)}
        >
          {rows.map((row) => {
            const common = { ...keys.itemProps(row.key), level: row.level, selected: row.key === selectedKey, onClick: () => activate(row.key) };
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
                  working={pickMark(signals) === 'working'}
                  mark={<ThreadMark signals={signals} />}
                />
              );
            }
            const { node, parent, expandable, expanded } = row;
            // A closed row speaks for its subthreads too; an open one leaves them to their own rows.
            const signals = expanded || parent ? ownSignals(node, sources) : totals.get(node.thread.id)!;
            const showsProject = !parent || parent.thread.projectId !== node.thread.projectId;
            return (
              <ThreadRow
                key={row.key}
                {...common}
                title={titleOf(node)}
                detail={showsProject ? projectOf(node.thread.projectId) : undefined}
                expanded={expandable ? expanded : undefined}
                onToggle={expandable ? () => toggle(row.key) : undefined}
                working={pickMark(signals) === 'working'}
                mark={<ThreadMark signals={signals} />}
              />
            );
          })}
          {hidden > 0 && (
            <div {...keys.itemProps(MORE_KEY)} role="treeitem" aria-level={1} className="thread-more row-hover" onClick={() => activate(MORE_KEY)}>
              {t('frame.next.threads.more', { count: hidden })}
            </div>
          )}
        </div>
      )}
    </div>
  );
}
