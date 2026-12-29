import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { paths, projectIdOfPath } from '../../../paths';
import { useTerminalTheme } from '../../../hooks/useTerminalTheme';
import { useWorkspaceCatalog } from '../../../hooks/useWorkspaceCatalog';
import { Button, EmptyState } from '../../ui';
import { useReturnToCurrentFrame } from '../useReturnToCurrentFrame';
import { readNextProjectId, saveNextProjectId } from './nextFrameStorage';
import { chatRequestFromLocation } from './openRequest';
import { focusWhenUsable } from './tabs/focusWhenUsable';
import NextTabBar from './tabs/NextTabBar';
import TabHost from './tabs/TabHost';
import { useNextTabs } from './tabs/useNextTabs';
import type { OpenTab } from './tabs/tabTypes';

/** The project of the URL, else the one this screen remembered. It also gives the terminal theme its project. */
function useNextProject(urlId: string | undefined): string | null {
  const { setActiveProjectId } = useTerminalTheme();
  const [remembered, setRemembered] = useState(readNextProjectId);
  const projectId = urlId ?? remembered;

  useEffect(() => {
    if (!urlId) return;
    setRemembered(urlId);
    saveNextProjectId(urlId);
  }, [urlId]);
  useEffect(() => { setActiveProjectId(projectId); }, [projectId, setActiveProjectId]);

  return projectId;
}

/** Opens a tab for a conversation that search, a notification or a URL asks for, and takes the request off the location. */
function useChatRequests(open: OpenTab): void {
  const { pathname, search, state } = useLocation();
  const navigate = useNavigate();
  useEffect(() => {
    const chat = chatRequestFromLocation(search, state, projectIdOfPath(pathname));
    if (!chat) return;
    open('chat', { projectId: chat.projectId, sessionId: chat.sessionId }, chat.title);
    navigate(pathname, { replace: true, state: {} });
  }, [pathname, search, state, navigate, open]);
}

/** Where the focus goes when the last tab has been closed: the control it was on is gone. */
function useFocusWhenEmptied(count: number): RefObject<HTMLDivElement | null> {
  const ref = useRef<HTMLDivElement>(null);
  const hadTabs = useRef(count > 0);
  useEffect(() => {
    const emptied = hadTabs.current && count === 0;
    hadTabs.current = count > 0;
    if (emptied) focusWhenUsable(() => ref.current);
  }, [count]);
  return ref;
}

/** The new screen (still being built): the place of its one-column sidebar and of the content. */
export default function NextFrame() {
  const { t } = useTranslation(['workspace', 'common']);
  const navigate = useNavigate();
  const { pathname } = useLocation();
  const urlId = projectIdOfPath(pathname);
  const projectId = useNextProject(urlId);
  const { allProjects, projectsLoaded, error } = useWorkspaceCatalog();
  const returnToCurrent = useReturnToCurrentFrame();
  const tabs = useNextTabs();
  useChatRequests(tabs.open);
  const emptyRef = useFocusWhenEmptied(tabs.items.length);

  const project = allProjects.find((p) => String(p.id) === projectId);
  const projectLabel = project?.name
    ?? (projectId !== null && !projectsLoaded
      ? t(error ? 'workspace:frame.next.projectError' : 'common:states.loading')
      : t('workspace:frame.next.noProject'));

  return (
    <div className="next-frame">
      <aside className="next-frame-sidebar" aria-label={t('workspace:frame.next.sidebar')}>
        <h2 className="next-frame-title">{t('workspace:frame.next.title')}</h2>
        <dl className="next-frame-project">
          <dt>{t('workspace:frame.next.project')}</dt>
          <dd>{projectLabel}</dd>
        </dl>
        <div className="next-frame-actions">
          <Button onClick={() => navigate(paths.settings('appearance'))}>{t('workspace:frame.next.settings')}</Button>
          <Button variant="primary" onClick={returnToCurrent}>{t('workspace:frame.next.back')}</Button>
        </div>
      </aside>
      <main className={tabs.items.length > 0 ? 'next-frame-content has-tabs' : 'next-frame-content'}>
        {tabs.items.length > 0 ? (
          <>
            <NextTabBar items={tabs.items} activeId={tabs.activeId} onSelect={tabs.select} onClose={tabs.close} onMove={tabs.move} />
            <TabHost tabs={tabs} />
          </>
        ) : (
          <div ref={emptyRef} className="next-frame-empty" tabIndex={-1}>
            <EmptyState title={t('workspace:frame.next.emptyTitle')} description={t('workspace:frame.next.emptyDescription')} />
          </div>
        )}
      </main>
      <style>{`
        .next-frame { position: absolute; inset: 0; display: flex; overflow: hidden; }
        .next-frame-sidebar {
          flex: 0 0 260px; min-width: 0; overflow-y: auto;
          display: flex; flex-direction: column; gap: var(--space-4);
          padding: var(--space-4); background: var(--bg-card);
        }
        .next-frame-title { margin: 0; font-size: var(--font-lg); line-height: 1.4; color: var(--text); }
        .next-frame-project { margin: 0; }
        .next-frame-project dt { font-size: var(--font-xs); color: var(--text-dim); }
        .next-frame-project dd { margin: var(--space-1) 0 0; font-size: var(--font-md); color: var(--text); overflow-wrap: anywhere; }
        .next-frame-actions { display: flex; flex-wrap: wrap; gap: var(--space-2); }
        .next-frame-content { flex: 1; min-width: 0; overflow-y: auto; }
        .next-frame-content.has-tabs { display: flex; flex-direction: column; overflow: hidden; }
        .next-frame-empty:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
        @media (max-width: 768px) {
          .next-frame { flex-direction: column; overflow-y: auto; }
          .next-frame-sidebar { flex: 0 0 auto; overflow: visible; }
          .next-frame-content { flex: 1 0 auto; overflow: visible; }
          .next-frame-content.has-tabs { flex: 1 0 80%; overflow: hidden; }
        }
      `}</style>
    </div>
  );
}
