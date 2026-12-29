import { useEffect, useRef, useState, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation, useNavigate } from 'react-router-dom';
import { projectIdOfPath } from '../../../paths';
import { useTerminalTheme } from '../../../hooks/useTerminalTheme';
import { EmptyState } from '../../ui';
import { readNextProjectId, saveNextProjectId } from './nextFrameStorage';
import { chatRequestFromLocation } from './openRequest';
import { focusWhenUsable } from './tabs/focusWhenUsable';
import NextTabBar from './tabs/NextTabBar';
import TabHost from './tabs/TabHost';
import { useNextTabs } from './tabs/useNextTabs';
import type { OpenTab } from './tabs/tabTypes';

/** Remembers the project of the URL, and gives the terminal theme that one or the remembered one. */
function useNextProject(urlId: string | undefined): void {
  const { setActiveProjectId } = useTerminalTheme();
  const [remembered, setRemembered] = useState(readNextProjectId);
  const projectId = urlId ?? remembered;

  useEffect(() => {
    if (!urlId) return;
    setRemembered(urlId);
    saveNextProjectId(urlId);
  }, [urlId]);
  useEffect(() => { setActiveProjectId(projectId); }, [projectId, setActiveProjectId]);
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

/** The content of the new screen (still being built); its sidebar stands beside it, outside (FrameHost). */
export default function NextFrame() {
  const { t } = useTranslation('workspace');
  const { pathname } = useLocation();
  useNextProject(projectIdOfPath(pathname));
  const tabs = useNextTabs();
  useChatRequests(tabs.open);
  const emptyRef = useFocusWhenEmptied(tabs.items.length);

  return (
    <div className="next-frame">
      <main className={tabs.items.length > 0 ? 'next-frame-content has-tabs' : 'next-frame-content'}>
        {tabs.items.length > 0 ? (
          <>
            <NextTabBar items={tabs.items} activeId={tabs.activeId} onSelect={tabs.select} onClose={tabs.close} onMove={tabs.move} />
            <TabHost tabs={tabs} />
          </>
        ) : (
          <div ref={emptyRef} className="next-frame-empty" tabIndex={-1}>
            <EmptyState title={t('frame.next.emptyTitle')} description={t('frame.next.emptyDescription')} />
          </div>
        )}
      </main>
      <style>{`
        .next-frame { position: absolute; inset: 0; display: flex; overflow: hidden; }
        .next-frame-content { flex: 1; min-width: 0; overflow-y: auto; }
        .next-frame-content.has-tabs { display: flex; flex-direction: column; overflow: hidden; }
        .next-frame-empty:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
      `}</style>
    </div>
  );
}
