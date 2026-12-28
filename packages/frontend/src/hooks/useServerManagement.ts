import type { RouteBody } from '@azito/contract';
import type { FirewallDiagnosis } from '../types/notification';
import { useCallback, useEffect, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApi } from '../api/contractClient';
import { useNotificationChannel } from './useNotificationChannel';
import { useServerStatuses } from './useServerStatuses';
import type { InstallStep } from '../components/ui';
import type { Pane } from '../pages/workspace/types';
import { useToast } from './useToast';
import type { MuxDriverKind, MuxRuntime, MuxStatusItem } from '@azito/shared';
import type { HostProfile } from '../lib/hostProfile';

export interface Server {
  name: string;
  type: string;
  host?: string;
  /** The OS / architecture of the server's host (not `host`, the address). Null: not recorded yet. */
  hostProfile?: HostProfile | null;
  agentPort?: number;
  hasAgentToken?: boolean;
  agentVersion?: string;
  sshHost?: string;
  defaultMux: MuxDriverKind;
  /** Old names of servers merged into this one (migration 079); saved tabs are re-pointed. TODO(#313): remove after one release. */
  aliases?: string[];
  muxRuntime?: MuxRuntime;
  hubVersion?: string;
  /** Issue #29: declared isolation intent — see servers.isolationIntent's server-side doc comment. */
  isolationIntent?: boolean;
  /** ISO timestamp of the isolation doctor's last check, or null/undefined if never run. */
  isolationVerifiedAt?: string | null;
  /** How many chats may run at once on this server; null means unlimited. */
  maxChats: number | null;
}

export type { Pane };

export interface TmuxWindow {
  index: number;
  name: string;
  panes: Pane[];
  activity?: number;
  ref: string;
  windowId: number | null;
}

export interface Session {
  name: string;
  /** The mux the session lives in (a tmux and a misao session can share a name). See lib/sessionKind.ts. */
  kind?: MuxDriverKind;
  /** Kept from an earlier listing because its mux could not be listed now (see keepUnavailableKinds). */
  stale?: boolean;
  attached: boolean;
  windowCount: number;
  windows: TmuxWindow[];
}

export interface ServerStatus {
  status: 'online' | 'offline' | 'error' | 'checking';
  /** One entry per mux kind the server can host (absent while checking or when the check failed). */
  mux?: Partial<Record<MuxDriverKind, MuxStatusItem>>;
  agentVersion?: string;
  hubVersion?: string;
  versionMatch?: boolean;
  message?: string;
  firewall?: FirewallDiagnosis;
}

/** The server list's refresh and its "add a server" form. Everything else is done on a server's own page. */
export function useServerManagement() {
  const { t } = useTranslation('servers');
  const { refresh: refreshStatuses } = useServerStatuses();
  const { showToast } = useToast();

  const [addServerModal, setAddServerModal] = useState(false);
  const [addName, setAddName] = useState('');
  const [addAutoInstall, setAddAutoInstall] = useState(true);
  const [addType, setAddType] = useState<'agent'>('agent');
  const [addHost, setAddHost] = useState('');
  const [addPort, setAddPort] = useState('3002');
  const [addToken, setAddToken] = useState('');
  const [addMuxRuntime, setAddMuxRuntime] = useState<MuxRuntime>('system');
  const [addInstallSteps, setAddInstallSteps] = useState<InstallStep[]>([]);
  const [addLoading, setAddLoading] = useState(false);

  const refreshAll = useCallback(async () => {
    // refresh は /servers の取得だけを待つ（各サーバーの状態の探査はバックグラウンドで進む）。
    try {
      await refreshStatuses();
    } catch (err) {
      console.warn('[useServerManagement] refreshAll: refreshStatuses failed:', err);
    }
  }, [refreshStatuses]);

  // Event-driven refresh via WebSocket
  useNotificationChannel({
    onSessionsUpdated: useCallback(() => {
      refreshAll();
    }, [refreshAll]),
  });

  // Initial fetch + fallback polling (60s safety net)
  useEffect(() => {
    refreshAll();
    const interval = setInterval(refreshAll, 60000);
    return () => clearInterval(interval);
  }, [refreshAll]);

  const handleAddServer = useCallback(async () => {
    if (!addName.trim()) return showToast(t('validation.nameRequired'), { error: true });
    if (!addHost.trim()) return showToast(t('validation.hostRequired'), { error: true });

    if (addAutoInstall) {
      setAddLoading(true);
      setAddInstallSteps([]);
      // Also when the request is refused or does not get there: the button does not stay at "installing".
      const res = await (callApi('POST /api/servers', { body: { name: addName.trim(), host: addHost.trim(), autoInstall: true } }) as Promise<{
        ok?: boolean; error?: string; code?: string; steps?: InstallStep[]; type?: string; fallback?: boolean; startMethod?: string; misaoError?: string;
      }>).finally(() => setAddLoading(false));
      if (res.steps) setAddInstallSteps(res.steps);
      if (res.error && !res.fallback) return showToast(res.code === 'macos_local_network_permission' ? t('localNetwork.guidance') : res.error, { error: true });
      if (res.fallback) {
        showToast(t('toast.agentInstallFellBack', { error: res.error }), { error: true });
      }
      if (res.type === 'agent' && res.startMethod === 'nohup') {
        showToast(t('toast.agentStartedViaNohup'));
      }
      // The agent is installed and registered; only misao is missing, and the server's Setup row can install it again.
      if (res.misaoError) showToast(t('setup.misaoInstallFailedOnAdd', { error: res.misaoError }), { error: true });
      setAddServerModal(false);
      setAddName(''); setAddHost(''); setAddAutoInstall(true);
      setAddType('agent'); setAddPort('3002'); setAddToken('');
      setAddInstallSteps([]);
      refreshAll();
      return;
    }

    if (addType === 'agent') {
      if (!addPort.trim()) return showToast(t('validation.portRequired'), { error: true });
      if (!addToken.trim()) return showToast(t('validation.tokenRequired'), { error: true });
    }
    const body: Record<string, unknown> = {
      name: addName.trim(),
      type: addType,
      host: addHost.trim(),
      muxRuntime: addMuxRuntime,
    };
    if (addType === 'agent') {
      body.agentPort = parseInt(addPort.trim(), 10);
      body.agentToken = addToken.trim();
    }
    const res = await callApi('POST /api/servers', { body: body as RouteBody<'POST /api/servers'> });
    if (res.error) return showToast(res.error, { error: true });
    setAddServerModal(false); setAddName(''); setAddHost('');
    setAddAutoInstall(true); setAddType('agent'); setAddPort('3002'); setAddToken('');
    setAddMuxRuntime('system');
    refreshAll();
  }, [addName, addHost, addAutoInstall, addType, addPort, addToken, addMuxRuntime, refreshAll, showToast, t]);

  return {
    refreshAll,
    handleAddServer,
    addServerModal, setAddServerModal,
    addName, setAddName,
    addAutoInstall, setAddAutoInstall,
    addType, setAddType,
    addHost, setAddHost,
    addPort, setAddPort,
    addToken, setAddToken,
    addMuxRuntime, setAddMuxRuntime,
    addInstallSteps,
    addLoading,
  };
}
