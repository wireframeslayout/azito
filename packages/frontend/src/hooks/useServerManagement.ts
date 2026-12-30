import type { FirewallDiagnosis } from '../types/notification';
import { useCallback, useEffect } from 'react';
import { useNotificationChannel } from './useNotificationChannel';
import { useAddServerForm } from './useAddServerForm';
import type { Pane } from '../pages/workspace/types';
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
  const form = useAddServerForm();
  const { refreshAll } = form;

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

  return form;
}
