import { Suspense, lazy } from 'react';
import { useLocation } from 'react-router-dom';
import { WaitingItemsProvider } from '../actions/useWaitingItems';
import ProjectSidebar from '../ProjectSidebar';
import TerminalBackdrop from '../TerminalBackdrop';
import { LoadingState } from '../ui';
import { isGlobalPagePath } from '../../paths';
import { MOBILE_SHELL_SLOT_ID } from '../../hooks/useMobileShellPortalNode';
import { useFrame } from './FrameProvider';
import FrameArrival from './FrameArrival';
import NextFrameHost from './NextFrameHost';
import NextSidebarHost from './NextSidebarHost';
import WorkspaceLoadFailure from './WorkspaceLoadFailure';
import { useKeepCurrentProject } from './useReturnToCurrentFrame';
import { useIsMobile } from '../../hooks/useIsMobile';
import BackCloses from './next/mobile/BackCloses';
import { ThreadsProvider } from '../../hooks/useThreads';

// Only a failed load is taken here (after an update of the hub the file of the old name is gone); an error in drawing
// the screen goes where it always did.
const Workspace = lazy(() => import('../../pages/Workspace').catch((error: unknown) => {
  console.error('The workspace could not be loaded', error);
  return { default: WorkspaceLoadFailure };
}));
const GlobalPageShell = lazy(() => import('../global/GlobalPageShell'));

/**
 * The outermost frame of the workspace: only the chosen one is drawn, or two would connect to the same terminals and
 * register the same "open this" handlers. The global pages sit at the same place in the tree for both, so switching
 * from the settings page does not remount it.
 */
export default function FrameHost() {
  const location = useLocation();
  const isGlobal = isGlobalPagePath(location.pathname);
  const { frame, destination, arrive } = useFrame();
  const current = frame === 'current';
  const isMobile = useIsMobile();
  // Until it has arrived, the URL is still the new screen's.
  useKeepCurrentProject(current && !destination, location.pathname);

  return (
    // Around both the sidebar and the content, and always there: switching the frame makes nothing anew.
    <WaitingItemsProvider enabled={!current}>
    <ThreadsProvider enabled={!current}>
      {/* The narrow screen's list of threads is laid over this row. */}
      <div style={{ flex: 1, overflow: 'hidden', display: 'flex', position: 'relative', background: 'var(--bg-card)' }}>
        {current && (
          <div className="project-sidebar-desktop" style={{ height: '100%' }}>
            <ProjectSidebar />
          </div>
        )}
        {/* Outside the content column, which a global page hides: the sidebar stays. */}
        {!current && <NextSidebarHost />}
        {/* Only there: the current screen keeps "back" as it was. */}
        {!current && isMobile && <BackCloses />}
        <div className="workspace-panel" style={{ flex: 1, minWidth: 0, overflow: 'hidden', position: 'relative', isolation: 'isolate', display: 'flex', flexDirection: 'column' }}>
          <TerminalBackdrop variant="app" />
          {/* SP チップ行の常設スロット（Issue #69 T8b）: Workspace／WorkspaceLayout が
              自身のチップ行・ナビシート・タブスイッチャーシートをここへ createPortal する。
              グローバルページ表示中に Workspace 自身のサブツリーが display:none で隠れても、
              このスロットは常設（flex column の最上段）のため隠れない。SP 以外は空のまま
              （中身が mobile 限定のため高さゼロ、既存デスクトップ表示に影響しない）。
              zIndex は付けない: このスロット自体に z-index を持たせるとここが独自の
              stacking context になり、下（コンテンツ側）で position:fixed の全画面シート
              （TaskDetailMenu 等、このスロットの外＝タスクパネル側でレンダーされる）が
              どれだけ高い z-index を積んでも、スロット全体の背後に埋もれてしまう
              （Issue #338 レビュー指摘）。チップ行自体は position:fixed で全画面を覆わない
              ため z-index 不要 — 各シート側が自身の z-index で正しく前面に出る。 */}
          <div id={MOBILE_SHELL_SLOT_ID} style={{ flexShrink: 0, position: 'relative' }} />
          <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
            <div style={{ display: isGlobal ? 'none' : 'contents' }}>
              {!current && <NextFrameHost />}
              {current && destination && <FrameArrival destination={destination} onArrive={arrive} />}
              {current && !destination && (
                <Suspense fallback={<LoadingState />}>
                  <Workspace />
                </Suspense>
              )}
            </div>
            {isGlobal && (
              <Suspense fallback={<LoadingState />}>
                <GlobalPageShell />
              </Suspense>
            )}
          </div>
        </div>
      </div>
      <style>{`
        .project-sidebar-desktop { display: block; }
        .workspace-panel { background: var(--bg); }
        @media (min-width: 769px) {
          .project-sidebar-desktop + .workspace-panel {
            border-left: 1px solid var(--border);
          }
        }
        @media (max-width: 768px) {
          .project-sidebar-desktop { display: none !important; }
        }
      `}</style>
    </ThreadsProvider>
    </WaitingItemsProvider>
  );
}
