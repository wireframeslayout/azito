import ConversationHeldNotice from './chat/ConversationHeldNotice';
import { GlobalSearchProvider } from './search/GlobalSearch';
import { WorkspaceCatalogProvider } from '../hooks/useWorkspaceCatalog';
import { CrossProjectNavigationProvider } from '../hooks/useCrossProjectNavigation';
import { WorkspaceTargetsProvider } from '../hooks/useWorkspaceTargets';
import { AgentActivityProvider } from '../hooks/useAgentActivity';
import { ChatSessionsProvider } from '../hooks/useChatSessions';
import { ConversationDirectoryProvider } from '../hooks/useConversationDirectory';
import { NotificationCenterProvider } from '../hooks/useNotificationCenter';
import { ToastProvider } from '../hooks/useToast';
import { FileUploadProvider } from './files/upload/FileUploadProvider';
import { ConfirmProvider } from '../hooks/useConfirm';
import { HotkeyProvider } from '../hooks/useHotkeys';
import { LeftBehindProvider } from '../hooks/useLeftBehind';
import { ProjectDeletionProvider } from '../hooks/useProjectDeletion';
import { TerminalThemeProvider } from '../hooks/useTerminalTheme';
import { StatusBar } from './StatusBar';
import { useServerResources, ServerResourcesProvider } from '../hooks/useServerResources';
import { ServerStatusProvider } from '../hooks/useServerStatuses';
import { SystemUpdateProvider } from '../hooks/useSystemUpdate';
import { HealthProvider } from '../hooks/useHealth';
import { HubVersionNotice } from './system/HubVersionNotice';
import { useReturnUnsentMessages } from './chat/useReturnUnsentMessages';
import { UpdateOverlay } from './system/UpdateOverlay';
import { UpgradeBanner } from './system/UpgradeBanner';
import ReadOnlyBanner from './ReadOnlyBanner';
import PairingOffer from './PairingOffer';
import { MOBILE_STATUS_SLOT_ID } from '../hooks/useMobileShellPortalNode';
import { FrameProvider } from './frame/FrameProvider';
import FrameHost from './frame/FrameHost';

export default function Layout() {
  useReturnUnsentMessages();
  const { data: resourceData } = useServerResources(30000);
  const servers = resourceData?.servers ?? [];

  return (
    <TerminalThemeProvider>
    <ToastProvider>
    {/* Above the panels: an upload goes on when the file panel is closed. */}
    <FileUploadProvider>
    {/* ConfirmDialog is rendered by ConfirmProvider and shares the same overlay stack. */}
    <HotkeyProvider>
    <ConfirmProvider>
    <FrameProvider>
    <LeftBehindProvider>
    <WorkspaceCatalogProvider>
    <WorkspaceTargetsProvider>
    <CrossProjectNavigationProvider>
    <ProjectDeletionProvider>
      <AgentActivityProvider>
      <ChatSessionsProvider>
      <ConversationDirectoryProvider>
      <NotificationCenterProvider>
      <GlobalSearchProvider>
      <ServerResourcesProvider servers={servers}>
      <ServerStatusProvider>
      <SystemUpdateProvider>
      <HealthProvider>
      <div style={{ display: 'flex', flexDirection: 'column', height: '100%', overflow: 'hidden' }}>
        <HubVersionNotice />
        <ReadOnlyBanner />
        <PairingOffer />
        <UpgradeBanner />
        <ConversationHeldNotice />
        <FrameHost />
        <StatusBar servers={servers} />
        {/* SP 常駐ステータスバーのスロット（Issue #338 T13）: mobile-shell-slot と対になる
            下端版。flexShrink:0 で高さ分だけ上のコンテンツ行（FrameHost の
            project-sidebar-desktop + workspace-panel）が自動的に縮むため、SP の文脈フッター（TerminalQuickKeyBar /
            PromptInputBar、いずれも in-flow でコンテンツ列末尾に描画される）はこのスロットの
            分だけ自然に上へ積まれる — --sp-footer-h のような bottom オフセット計算は不要
            （Issue #263 で導入・Issue #338 T1 で拡張された機構は、唯一の消費者だった
            FloatingActivityPill の廃止に伴い不要になったため削除した）。デスクトップでは
            Workspace 側が MobileStatusBar 自体をレンダーしないため常に空のまま（高さ0）。 */}
        <div id={MOBILE_STATUS_SLOT_ID} style={{ flexShrink: 0, position: 'relative' }} />
        <UpdateOverlay />
      </div>
      </HealthProvider>
      </SystemUpdateProvider>
      </ServerStatusProvider>
      </ServerResourcesProvider>
      </GlobalSearchProvider>
      </NotificationCenterProvider>
      </ConversationDirectoryProvider>
      </ChatSessionsProvider>
      </AgentActivityProvider>
    </ProjectDeletionProvider>
    </CrossProjectNavigationProvider>
    </WorkspaceTargetsProvider>
    </WorkspaceCatalogProvider>
    </LeftBehindProvider>
    </FrameProvider>
    </ConfirmProvider>
    </HotkeyProvider>
    </FileUploadProvider>
    </ToastProvider>
    </TerminalThemeProvider>
  );
}
