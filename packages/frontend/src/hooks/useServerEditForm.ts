import { useCallback, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiAt } from '../api/contractClient';
import type { Server } from './useServerManagement';
import { useToast } from './useToast';
import type { MuxDriverKind, MuxRuntime } from '@azito/shared';
import { defaultMuxOptions, editableDefaultMux, editableMuxRuntime } from '../lib/muxRuntimeForm';

// ServerDetailPage の編集モーダル専用フック。useServerManagement は全サーバーの
// セッション取得 + 60sポーリング + イベント購読を伴うため、編集フォーム状態と
// PUT /api/servers/:name 送信だけが必要なこの画面では使わない（不要な購読を避ける）。
export function useServerEditForm() {
  const [editServer, setEditServer] = useState<Server | null>(null);
  const [editType, setEditType] = useState<'agent'>('agent');
  const [editHost, setEditHost] = useState('');
  const [editPort, setEditPort] = useState('3002');
  const [editToken, setEditToken] = useState('');
  const [editMuxRuntime, setEditMuxRuntime] = useState<MuxRuntime>('system');
  const [editDefaultMux, setEditDefaultMux] = useState<MuxDriverKind>('tmux');
  // Issue #29 review (3rd pass), Important finding 4: isolationIntent had no
  // UI — the only way to declare a server isolated was a raw PUT. Mirrors
  // the other edit* fields: seeded from the server row on open, sent back
  // unconditionally for agent-type servers (the no-op-preserving guard lives
  // server-side in routes.ts, see Important finding 2).
  const [editIsolationIntent, setEditIsolationIntent] = useState(false);
  const { showToast } = useToast();
  const { t } = useTranslation('servers');

  const openEditModal = useCallback((srv: Server) => {
    setEditServer(srv);
    setEditType('agent');
    setEditHost(srv.host ?? '');
    setEditPort(String(srv.agentPort ?? '3002'));
    setEditToken('');
    setEditMuxRuntime(editableMuxRuntime(srv.muxRuntime));
    setEditDefaultMux(editableDefaultMux(srv.defaultMux, defaultMuxOptions(srv.type, srv.hostProfile)));
    setEditIsolationIntent(srv.isolationIntent ?? false);
  }, []);

  // 成功時のみ true を返す。呼び出し元はこれを見て、バリデーション失敗/APIエラー時に
  // refresh を走らせないようにする。
  const handleEditServer = useCallback(async (): Promise<boolean> => {
    if (!editServer) return false;
    // A local server has no connection settings to edit; only its mux settings can change.
    const body: Record<string, unknown> = { muxRuntime: editMuxRuntime, defaultMux: editDefaultMux };
    if (editServer.type !== 'local') {
      if (!editHost.trim()) { showToast('Host is required'); return false; }
      if (!editPort.trim()) { showToast('Port is required'); return false; }
      body.type = editType;
      body.host = editHost.trim();
      body.agentPort = parseInt(editPort.trim(), 10);
      if (editToken.trim()) {
        body.agentToken = editToken.trim();
      }
      body.isolationIntent = editIsolationIntent;
    }
    const res = await (callApiAt('PUT /api/servers/:name', `/servers/${encodeURIComponent(editServer.name)}`, { body: body }) as Promise<{ error?: string; windowCount?: number; sessionCount?: number; isolationCleanup?: 'done' | 'failed' | 'skipped' }>);
    if (res.error) {
      // Issue #29 review, Critical finding 1: the false->true isolation gate
      // (routes.ts) rejects with this error code + windowCount when windows
      // may already hold injected credentials — translate it into a
      // localized, count-bearing toast rather than showing the raw code.
      // Issue #29 review (5th pass), Critical finding 1: the same gate also
      // rejects with `isolation_intent_blocked_by_live_sessions` (+
      // sessionCount) when a live tmux session exists on the server with no
      // corresponding `windows` row, and with
      // `isolation_intent_blocked_by_session_check_failure` when listing
      // those sessions itself failed (fail-closed) — both need their own
      // localized toast for the same reason the windows case does.
      if (res.error === 'isolation_intent_blocked_by_windows') {
        showToast(t('overview.isolationBlockedByWindowsToast', { count: res.windowCount ?? 0 }));
      } else if (res.error === 'isolation_intent_blocked_by_live_sessions') {
        showToast(t('overview.isolationBlockedByLiveSessionsToast', { count: res.sessionCount ?? 0 }));
      } else if (res.error === 'isolation_intent_blocked_by_session_check_failure') {
        showToast(t('overview.isolationBlockedBySessionCheckFailureToast'));
      } else if (res.error === 'isolation_intent_requires_scoped_auth') {
        // Issue #29 Step 2 C-1: the server-side gate (routes.ts) rejects a
        // false->true declaration (and a true->true cleanup-retry entry)
        // while AZITO_SCOPED_AUTH is off — the client-side toggle-disable in
        // ServerModals.tsx already tries to prevent reaching this in the
        // common case, but the flag can flip between page load and submit,
        // so the 409 still needs its own toast rather than falling through
        // to the raw error code below.
        showToast(t('overview.isolationRequiresScopedAuthToast'));
      } else if (res.error === 'isolation_intent_blocks_connection_change') {
        // Issue #29 review (8th pass), Critical finding 1: the server-side
        // gate now rejects ANY connection-info change while isolation is
        // (or would remain) enabled, not just the false->true transition —
        // give it its own localized toast instead of falling through to the
        // raw error code below.
        showToast(t('overview.isolationBlocksConnectionChangeToast'));
      } else {
        showToast(res.error);
      }
      return false;
    }
    // Issue #29 review (3rd pass), Important finding 4: a false->true
    // transition attempts a synchronous cleanup of any previously-distributed
    // operator token server-side (routes.ts attemptIsolationCleanup) — surface
    // a non-'done' outcome immediately via toast, in addition to the existing
    // OverviewSection Notice the next isolationReport fetch will pick up.
    if (res.isolationCleanup === 'failed') showToast(t('overview.isolationCleanupToastFailed'));
    else if (res.isolationCleanup === 'skipped') showToast(t('overview.isolationCleanupToastSkipped'));
    setEditServer(null);
    return true;
  }, [editServer, editType, editHost, editPort, editToken, editMuxRuntime, editDefaultMux, editIsolationIntent, showToast, t]);

  return {
    editServer, setEditServer,
    editType, setEditType,
    editHost, setEditHost,
    editPort, setEditPort,
    editToken, setEditToken,
    editMuxRuntime, setEditMuxRuntime,
    editDefaultMux, setEditDefaultMux,
    editIsolationIntent, setEditIsolationIntent,
    openEditModal,
    handleEditServer,
  };
}
