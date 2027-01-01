import type { IServerRepository } from '../servers/Server';
import type { MuxDriverRegistry } from '../tmux/MuxDriverRegistry';
import type { Window } from '../windows/Window';

export interface WindowPresenceDeps {
  serverRepo: Pick<IServerRepository, 'findByName'>;
  muxDriverRegistry: Pick<MuxDriverRegistry, 'resolve'>;
}

/** `unknown`: the server could not say. A sleeping window is not on its server. */
export async function windowPresence(deps: WindowPresenceDeps, window: Window): Promise<'there' | 'gone' | 'unknown'> {
  if (window.sleeping) return 'gone';
  const server = deps.serverRepo.findByName(window.serverName);
  if (!server) return 'unknown';
  try {
    const driver = deps.muxDriverRegistry.resolve(server);
    const ref = window.muxRef ?? await driver.resolveRef(server, window.tmuxTarget);
    return ref !== null && await driver.windowExists(server, ref) ? 'there' : 'gone';
  } catch (err) {
    console.warn(`[windows] window ${window.id} could not be looked for: ${err instanceof Error ? err.message : String(err)}`);
    return 'unknown';
  }
}
