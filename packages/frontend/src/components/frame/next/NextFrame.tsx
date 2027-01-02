import { useEffect, useRef, type RefObject } from 'react';
import { useTranslation } from 'react-i18next';
import { useLocation } from 'react-router-dom';
import { useIsReadOnly } from '../../../hooks/useAuthSelf';
import { isGlobalPagePath, projectIdOfPath } from '../../../paths';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { Button, CompactState } from '../../ui';
import { Icon } from '../../ui/Icon';
import { useNextBrowserKeepalive } from './browser/useNextBrowserKeepalive';
import { useTabHistory } from './history/useTabHistory';
import { hidesBottomMenu } from './mobile/destinations';
import { useActiveTab } from './mobile/activeTabStore';
import { readLayers } from './mobile/mobileLayers';
import { saveNextProjectId } from './nextFrameStorage';
import { focusWhenUsable } from './tabs/focusWhenUsable';
import TabPanes from './tabs/TabPanes';
import { useNextTabs } from './tabs/useNextTabs';
import { useOpenNewThread } from './useOpenNewThread';
import { useTabRequests } from './useTabRequests';
import { useThreadTabsRetention } from './useThreadTabsRetention';

/** Remembers the project of the URL: "back" from a global page goes to it. */
function useRememberProject(urlId: string | undefined): void {
  useEffect(() => {
    if (urlId) saveNextProjectId(urlId);
  }, [urlId]);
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
  const { pathname, state } = useLocation();
  const isMobile = useIsMobile();
  const readOnly = useIsReadOnly();
  useRememberProject(projectIdOfPath(pathname));
  // Under the narrow screen's list of threads the tabs are as unseen as under a global page.
  const listed = isMobile && readLayers(state).list;
  const covered = isGlobalPagePath(pathname) || listed;
  const tabs = useNextTabs(covered);
  const opening = useTabRequests(tabs.open);
  useTabHistory(opening);
  const openNewThread = useOpenNewThread();
  useThreadTabsRetention(tabs);
  useNextBrowserKeepalive();
  const emptyRef = useFocusWhenEmptied(tabs.items.length);
  const activeTab = useActiveTab();
  // The menu keeps clear of the phone's own bar at the bottom; without it, the screen does.
  const bare = isMobile && hidesBottomMenu(readLayers(state), pathname, activeTab?.kind ?? null, activeTab?.ownBack ?? false);

  return (
    <div className={bare ? 'next-frame is-bare' : 'next-frame'} inert={listed}>
      <main className={tabs.items.length > 0 ? 'next-frame-content has-tabs' : 'next-frame-content'}>
        {tabs.items.length > 0 ? (
          <TabPanes
            tabs={tabs}
            covered={covered}
            afterTabs={isMobile || readOnly ? undefined : (paneId) => (
              <button
                type="button"
                className="next-tab-action icon-btn"
                aria-label={t('frame.next.newThreadButton')}
                title={t('frame.next.newThreadButton')}
                onClick={() => {
                  // The new one goes to the pane whose "+" this is.
                  tabs.focusPane(paneId);
                  openNewThread({});
                }}
              >
                <Icon name="plus" size={16} />
              </button>
            )}
          />
        ) : (
          <div ref={emptyRef} className="next-frame-empty" tabIndex={-1}>
            <CompactState
              icon="transcript"
              title={t('frame.next.emptyTitle')}
              // A `read` device starts nothing.
              description={readOnly ? undefined : t('frame.next.emptyDescription')}
              action={!readOnly && (
                <Button variant="primary" onClick={() => openNewThread({})}>
                  <Icon name="plus" size={14} />
                  {t('frame.next.newThreadButton')}
                </Button>
              )}
            />
          </div>
        )}
      </main>
      <style>{`
        .next-frame { position: absolute; inset: 0; display: flex; overflow: hidden; }
        /* The list is over it: nothing of it may show through. */
        .next-frame[inert] { opacity: 0; }
        .next-frame.is-bare { padding-bottom: env(safe-area-inset-bottom); }
        :root[data-keyboard-open] .next-frame.is-bare, :root:has([data-quick-key-bar]) .next-frame.is-bare { padding-bottom: 0; }
        .next-frame-content { flex: 1; min-width: 0; overflow-y: auto; }
        .next-frame-content.has-tabs { display: flex; flex-direction: column; overflow: hidden; }
        .next-frame-empty { display: flex; flex-direction: column; justify-content: center; min-height: 100%; }
        .next-frame-empty:focus-visible { outline: 2px solid var(--accent); outline-offset: -2px; }
      `}</style>
    </div>
  );
}
