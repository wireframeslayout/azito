import { parseMuxRef, type MuxRef } from '@azito/shared';
import type { SqliteServerRepository } from '../../servers/SqliteServerRepository';
import type { SqliteWindowRepository } from '../../windows/SqliteWindowRepository';
import type { Window } from '../../windows/Window';
import { probeWindowLiveness, type DoctorMux } from '../../../cli/doctorMuxRegistry';
import { ServerUnreachableError, type AgentWindow } from './activeWork';

function refOf(window: Window): MuxRef {
  if (window.muxRef) return window.muxRef;
  const [workspace, rest] = window.tmuxTarget.split(':');
  if (!rest) throw new Error(`no window in "${window.tmuxTarget}"`);
  return { kind: 'tmux', workspace, window: rest.split('.')[0] };
}

/** The windows an agent was started in (not sleeping ones: they are closed), each asked through its own mux. */
export function agentWindowsOf(windows: Pick<SqliteWindowRepository, 'findAll'>, servers: Pick<SqliteServerRepository, 'findByName'>, mux: DoctorMux): AgentWindow[] {
  return windows
    .findAll()
    .filter((w) => !w.sleeping && (w.ownerType === 'task' || w.windowType === 'agent' || w.workerType !== null))
    .map((window) => ({
      label: `window W-${window.id} (${window.serverName}:${window.tmuxTarget})`,
      server: window.serverName,
      async panes() {
        const server = servers.findByName(window.serverName);
        if (!server) throw new ServerUnreachableError(`server ${window.serverName} is not registered`);
        const muxRef = window.muxRef ? JSON.stringify(window.muxRef) : null;
        const { alive, verified } = await probeWindowLiveness(mux, server, { tmuxTarget: window.tmuxTarget, muxRef });
        if (!verified) throw new ServerUnreachableError('its mux cannot be reached');
        if (!alive) return [];
        const ref = muxRef ? parseMuxRef(muxRef) : refOf(window);
        const panes = await mux.registry.resolveKind(ref.kind, server).listPanesByRef(server, ref);
        if (panes.length === 0) throw new Error('its panes cannot be listed');
        return panes.map((pane) => ({ command: pane.command, known: pane.commandKnown }));
      },
    }));
}
