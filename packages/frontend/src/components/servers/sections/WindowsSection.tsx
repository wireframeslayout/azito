import { useCallback, useMemo, useState } from 'react';
import type { MuxDriverKind } from '@azito/shared';
import { useTranslation } from 'react-i18next';
import { api } from '../../../api/client';
import { callApiAt } from '../../../api/contractClient';
import type { Server, Session } from '../../../hooks/useServerManagement';
import { useIsMobile } from '../../../hooks/useIsMobile';
import { terminalRefFromWindow, terminalRefDisplayLabel, terminalTabId, resolveTerminalTarget, paneDeletePath, windowKillRequest, type TerminalRef } from '../../../lib/terminalRef';
import { stripPaneSuffix } from '@azito/shared';
import { resolveWindowTitle, formatWindowTitleLine } from '@azito/shared';
import { sessionWindowLabel, type WindowIndexEntry } from '../../../lib/windowDisplay';
import { preferredPaneOrdinal } from '../../../lib/paneState';
import { refUsesMuxRoutes } from '../../../lib/sessionKind';
import { muxCreateFailureText } from '../../../lib/muxKindChoice';
import { useMisaoInstallOffer } from '../../../hooks/useMisaoInstallOffer';
import { errorMessageOf } from '../../../lib/apiResult';
import { useConfirm } from '../../../hooks/useConfirm';
import { useToast } from '../../../hooks/useToast';
import WindowTreePopover from '../WindowTreePopover';
import CreateSessionModal from '../CreateSessionModal';
import { TerminalContainer } from '../../TerminalContainer';
import { useFrame } from '../../frame/FrameProvider';
import { ProjectTerminalLook } from '../../../hooks/useTerminalLook';
import { EmptyState, LoadingState, Notice, Button } from '../../ui';
import { Icon } from '../../ui/Icon';
import { windowsEmptyView } from './windowsSectionState';

interface WindowsSectionProps {
  server: Server;
  sessions: Session[];
  sessionsState?: 'loading' | 'error' | 'partial' | 'ready';
  refresh: () => void;
  windowById: Map<number, WindowIndexEntry>;
  taskById: Map<number, { title?: string; projectId?: number }>;
  windowMetaError?: boolean;
}

export default function WindowsSection({ server, sessions, sessionsState = 'ready', refresh, windowById, taskById, windowMetaError = false }: WindowsSectionProps) {
  const { t } = useTranslation('servers');
  const { t: tw } = useTranslation('workspace');
  const confirm = useConfirm();
  const { showToast } = useToast();
  const isMobile = useIsMobile();
  const [showTree, setShowTree] = useState(false);
  const [createSessionOpen, setCreateSessionOpen] = useState(false);
  const [selectedRef, setSelectedRef] = useState<TerminalRef | null>(null);
  const [addingWindow, setAddingWindow] = useState(false);
  const [splittingPane, setSplittingPane] = useState(false);

  const firstRef = useMemo<TerminalRef | null>(() => {
    for (const sess of sessions) {
      for (const win of sess.windows) {
        return terminalRefFromWindow(server.name, win.windowId, win.ref, preferredPaneOrdinal(win) ?? 1);
      }
    }
    return null;
  }, [sessions, server.name]);

  const activeRef = selectedRef ?? firstRef;

  // The new screen gives a terminal the colors of its window's project; the current one colors the whole screen instead.
  const { frame } = useFrame();
  const shownWindow = activeRef?.kind === 'windowId' ? windowById.get(activeRef.windowId) : undefined;
  const lookProjectId = frame === 'next'
    ? shownWindow?.projectId ?? (shownWindow?.taskId != null ? taskById.get(shownWindow.taskId)?.projectId : undefined)
    : undefined;

  const activeLabel = useMemo(() => {
    if (!activeRef) return null;
    if (activeRef.kind === 'windowId') {
      const sessWin = sessions.flatMap(s => s.windows).find(w => w.windowId === activeRef.windowId);
      const pane = sessWin
        ? (activeRef.pane != null ? sessWin.panes.find(p => p.ordinal === activeRef.pane) : undefined) ?? sessWin.panes.find(p => p.active) ?? sessWin.panes[0]
        : undefined;
      const regWin = windowById.get(activeRef.windowId);
      const display = resolveWindowTitle({
        id: activeRef.windowId,
        paneTitle: pane?.title,
        paneCommand: pane?.command,
        label: regWin?.label, labelSource: regWin?.labelSource,
        workerType: regWin?.workerType,
        windowType: regWin?.windowType,
        taskTitle: regWin?.taskId != null ? taskById.get(regWin.taskId)?.title : undefined,
        tmuxTarget: sessWin ? sessionWindowLabel(sessions.find(s => s.windows.includes(sessWin!))!.name, sessWin) : undefined,
      });
      return formatWindowTitleLine(display);
    }
    const sessWin = sessions.flatMap((s) => s.windows.map((w) => ({ sessionName: s.name, win: w }))).find(({ win }) => win.ref === activeRef.ref);
    if (sessWin) return sessionWindowLabel(sessWin.sessionName, sessWin.win);
    const resolved = resolveTerminalTarget(activeRef, sessions);
    if (resolved) return stripPaneSuffix(resolved);
    return terminalRefDisplayLabel(activeRef);
  }, [activeRef, sessions, windowById, taskById]);

  const handleSelect = useCallback((ref: TerminalRef) => {
    setSelectedRef(ref);
    setShowTree(false);
  }, []);

  // Creation always goes through the mux routes with an explicit kind: a new session in the kind the user picked,
  // a new window in the kind of the session it is added to. A refusal comes back as a body, shown as text.
  const failureText = useCallback((res: unknown): string | null => muxCreateFailureText(res, tw), [tw]);
  const withMisaoInstall = useMisaoInstallOffer();

  // The modal shows the returned text, so a thrown error (network, 5xx) is returned like a refusal body.
  const handleCreateSession = useCallback(async (name: string, kind: MuxDriverKind): Promise<string | null> => {
    try {
      const res = await withMisaoInstall(server.name, () => callApiAt('POST /api/servers/:name/mux/workspaces', `/servers/${encodeURIComponent(server.name)}/mux/workspaces`, { body: { name, kind } }));
      const failure = failureText(res);
      if (failure === null) refresh();
      return failure;
    } catch (err) {
      return err instanceof Error ? err.message : String(err);
    }
  }, [server.name, refresh, failureText, withMisaoInstall]);

  const handleAddWindow = useCallback(async (sessionName: string, kind: MuxDriverKind) => {
    if (addingWindow) return;
    setAddingWindow(true);
    try {
      const res = await withMisaoInstall(server.name, () => callApiAt('POST /api/servers/:name/mux/workspaces/:workspace/windows', `/servers/${encodeURIComponent(server.name)}/mux/workspaces/${encodeURIComponent(sessionName)}/windows`, { body: { kind } }));
      const failure = failureText(res);
      if (failure !== null) {
        showToast(failure, { error: true });
        return;
      }
      refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { error: true });
    } finally {
      setAddingWindow(false);
    }
  }, [addingWindow, server.name, refresh, failureText, showToast, withMisaoInstall]);

  const handleSplitPane = useCallback(async (sessionName: string, windowName: string, direction: string, windowId?: number, ref?: string) => {
    if (splittingPane) return;
    setSplittingPane(true);
    const init = { method: 'POST', body: JSON.stringify({ direction }) };
    try {
      let path: string;
      if (windowId != null) {
        path = `/windows/${windowId}/panes`;
      } else if (refUsesMuxRoutes(ref)) {
        path = `/servers/${encodeURIComponent(server.name)}/mux/windows/${encodeURIComponent(ref)}/panes`;
      } else {
        path = `/servers/${encodeURIComponent(server.name)}/sessions/${sessionName}/windows/${encodeURIComponent(windowName)}/panes`;
      }
      const failure = errorMessageOf(await api<unknown>(path, init));
      if (failure) {
        showToast(failure, { error: true });
        return;
      }
      refresh();
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { error: true });
    } finally {
      setSplittingPane(false);
    }
  }, [splittingPane, server.name, refresh, showToast]);

  // Deleting what is on screen leaves `selectedRef` pointing at a pane ordinal / window that is gone: fall back to the first window.
  const handleDeletePane = useCallback(async (ref: TerminalRef, label: string, handle?: string) => {
    const ok = await confirm({ title: t('confirm.killPane'), message: t('confirm.killPaneMessage', { name: label }), danger: true });
    if (!ok) return;
    try {
      const failure = errorMessageOf(await api<unknown>(paneDeletePath(ref, handle), { method: 'DELETE' }));
      if (failure) {
        showToast(failure, { error: true });
        return;
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { error: true });
      return;
    }
    setSelectedRef(null);
    refresh();
  }, [confirm, showToast, refresh, t]);

  const handleKillWindow = useCallback(async (ref: TerminalRef, label: string) => {
    const ok = await confirm({ title: t('confirm.killWindow'), message: t('confirm.killWindowMessage', { name: label }), danger: true });
    if (!ok) return;
    const { path, method } = windowKillRequest(ref);
    try {
      const failure = errorMessageOf(await api<unknown>(path, { method }));
      if (failure) {
        showToast(failure, { error: true });
        return;
      }
    } catch (err) {
      showToast(err instanceof Error ? err.message : String(err), { error: true });
      return;
    }
    setSelectedRef(null);
    refresh();
  }, [confirm, showToast, refresh, t]);

  const metaErrorBar = windowMetaError ? (
    <div style={{ padding: '6px 12px', fontSize: 'var(--font-xs)', color: 'var(--text-dim)', display: 'flex', alignItems: 'center', gap: 8 }}>
      {t('windows.metaFetchError')}
      <button onClick={refresh} className="icon-btn" style={{ fontSize: 'var(--font-xs)', color: 'var(--accent)', cursor: 'pointer', background: 'none', border: 'none', padding: 0 }}>
        {t('windows.retry')}
      </button>
    </div>
  ) : null;

  const createSessionModal = createSessionOpen ? (
    <CreateSessionModal
      server={server}
      onClose={() => setCreateSessionOpen(false)}
      onCreate={async (name, kind) => {
        const failure = await handleCreateSession(name, kind);
        if (failure === null) setCreateSessionOpen(false);
        return failure;
      }}
    />
  ) : null;

  const emptyView = windowsEmptyView(sessionsState, sessions.length);
  if (emptyView === 'loading') return <LoadingState message={t('sessionState.loading')} />;

  if (emptyView === 'unavailable') return (
    <Notice tone="danger" role="alert" action={<Button size="sm" onClick={refresh}>{t('windows.retry')}</Button>}>
      {t(`sessionState.${sessionsState}`)}
    </Notice>
  );

  if (emptyView === 'empty') {
    return (
      <div>
        {metaErrorBar}
        {createSessionModal}
        <EmptyState title={t('windows.noSessions')} />
        <div style={{ textAlign: 'center', marginTop: 'var(--space-3)' }}>
          <button
            onClick={() => setCreateSessionOpen(true)}
            style={{
              background: 'var(--accent)', color: '#fff', border: 'none', // lint-allow: hex - white text on solid accent fill; no on-color token yet
              borderRadius: 'var(--radius-md)', padding: '8px 20px',
              fontSize: 'var(--font-sm)', cursor: 'pointer',
              display: 'inline-flex', alignItems: 'center', gap: 6,
            }}
          >
            <Icon name="plus" size={16} /> {t('windows.createSession')}
          </button>
        </div>
      </div>
    );
  }

  return (
    <div style={{ display: 'flex', flexDirection: 'column', height: '100%', position: 'relative' }}>
      {metaErrorBar}
      {sessionsState === 'loading' && <LoadingState message={t('sessionState.loading')} />}
      {(sessionsState === 'error' || sessionsState === 'partial') && <Notice tone="danger" role="alert" action={<Button size="sm" onClick={refresh}>{t('windows.retry')}</Button>}>{t(`sessionState.${sessionsState}`)}</Notice>}
      {createSessionModal}
      <div style={{
        display: 'flex', alignItems: 'center', gap: 8,
        padding: '8px 14px',
        borderBottom: '1px solid var(--border)',
        fontSize: 'var(--font-xs)',
      }}>
        <button
          onClick={() => setShowTree(!showTree)}
          style={{
            display: 'flex', alignItems: 'center', gap: 8,
            background: 'var(--bg-card)',
            border: '1px solid color-mix(in srgb, var(--accent) 40%, transparent)',
            borderRadius: 'var(--radius-md)',
            padding: '6px 12px',
            fontFamily: 'var(--font-label)',
            fontSize: 'var(--font-xs)',
            color: 'var(--text)',
            cursor: 'pointer',
          }}
        >
          {activeLabel ?? t('windows.selectWindow')}
          <span style={{ display: 'inline-flex', alignItems: 'center', color: 'var(--text-dim)' }}>
            <Icon name="chevron-down" size={14} rotate={showTree ? 180 : 0} />
          </span>
        </button>
        <div style={{ flex: 1 }} />
      </div>

      <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
        {activeRef ? (
          <ProjectTerminalLook projectId={lookProjectId}>
            <TerminalContainer
              key={terminalTabId(activeRef)}
              serverName={server.name}
              target={activeLabel ?? ''}
              terminalRef={activeRef}
              registeredWindow={activeRef.kind === 'windowId' ? windowById.get(activeRef.windowId) : undefined}
              sessions={sessions}
              onWindowChanged={refresh}
              onTargetRemoved={() => setSelectedRef(null)}
              onRetargetPane={(pane) => setSelectedRef({ ...activeRef, pane })}
            />
          </ProjectTerminalLook>
        ) : (
          <div style={{ color: 'var(--text-dim)', padding: '14px 16px', fontSize: 'var(--font-xs)' }}>{t('windows.noWindowSelected')}</div>
        )}
      </div>

      {showTree && (
        <WindowTreePopover
          sessions={sessions}
          serverName={server.name}
          selectedRef={activeRef}
          onSelect={handleSelect}
          onClose={() => setShowTree(false)}
          onCreateSession={() => setCreateSessionOpen(true)}
          onAddWindow={handleAddWindow}
          onSplitPane={handleSplitPane}
          onDeletePane={handleDeletePane}
          onKillWindow={handleKillWindow}
          addingWindow={addingWindow}
          splittingPane={splittingPane}
          isMobile={isMobile}
          windowById={windowById}
          taskById={taskById}
        />
      )}
    </div>
  );
}
