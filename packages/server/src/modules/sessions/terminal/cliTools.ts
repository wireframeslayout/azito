import fs from 'fs';
import path from 'path';
import { isSafeForCmd } from '../../agents/WorkerLaunch';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';
import { sessionDir } from '../../../shared/sessionRunner/sessionFiles';
import { withDirectHost } from '../host/runnerEnv';
import type { ConversationTools, HubEndpoint } from '../ConversationTools';
import type { Session } from '../Session';

/** What a CLI is started with to reach the hub's tools. */
export interface CliToolsFiles {
  /** The `--mcp-config` file. It holds the key. */
  configFile: string;
  allowedTools: string[];
  /** What keeps the hub out of a proxy of the user (the request carries the key), by the rules of the conversation's machine. */
  env: Record<string, string>;
}

/** The machine a conversation's CLI runs on: nothing about its command line or environment follows the hub's own OS. */
export interface CliHost {
  platform: NodeJS.Platform;
  /** Its environment as far as the hub knows it: its own for a conversation of the hub's machine, nothing for another. */
  env: NodeJS.ProcessEnv;
}

/**
 * A new key for the conversation's window, in a file of its folder (which goes with the conversation). Null when that could
 * not be prepared: the hub's tools are never why a CLI does not open. The reason is logged.
 */
export type CliToolsFor = (session: Session) => CliToolsFiles | null | Promise<CliToolsFiles | null>;

/** For a conversation on an agent server: where the hub is from there, and writing the file there; or why not. */
export type RemoteCliTarget = { at: HubEndpoint; write(content: string): Promise<string> } | { without: string };

export interface CliToolsDeps {
  tools: Pick<ConversationTools, 'cliGrant' | 'handedBack'>;
  /** `<data dir>/sessions`. */
  root: string;
  dbGeneration: number;
  guard: SecretFileGuard;
  host(session: Session): CliHost;
  /** Null for a conversation of the hub's machine. */
  remote(session: Session): Promise<RemoteCliTarget | null>;
  warn(message: string): void;
}

export function cliToolsFiles(deps: CliToolsDeps): CliToolsFor {
  return async (session) => {
    const without = (why: string): null => {
      deps.warn(`[sessions] conversation ${session.id}: its CLI is opened without the hub's tools: ${why}`);
      return null;
    };
    const host = deps.host(session);
    const remote = await deps.remote(session).catch((err: unknown) => ({ without: err instanceof Error ? err.message : String(err) }));
    if (remote) {
      if ('without' in remote) return without(remote.without);
      try {
        const { mcpConfig, allowedTools, directHost } = deps.tools.cliGrant(session, remote.at);
        const configFile = await remote.write(mcpConfig);
        // As for this machine's own: cmd.exe runs a `.cmd` shim and would read such characters of the path again.
        if (host.platform === 'win32' && !isSafeForCmd(configFile)) {
          deps.tools.handedBack(session.id);
          return without(`cmd.exe cannot be given the path ${configFile}`);
        }
        return { configFile, allowedTools, env: directHostEnv(host, directHost) };
      } catch (err) {
        deps.tools.handedBack(session.id);
        return without(err instanceof Error ? err.message : String(err));
      }
    }
    const dir = sessionDir(deps.root, deps.dbGeneration, session.id);
    const configFile = path.join(dir, 'cli-mcp.json');
    // Windows starts the CLI as a program, often a `.cmd` shim: cmd.exe would read such characters of the path again.
    if (host.platform === 'win32' && !isSafeForCmd(configFile)) return without(`cmd.exe cannot be given the path ${configFile}`);
    try {
      const { mcpConfig, allowedTools, directHost } = deps.tools.cliGrant(session);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      deps.guard.writeSecretFile(configFile, mcpConfig);
      return { configFile, allowedTools, env: directHostEnv(host, directHost) };
    } catch (err) {
      // A key that may have been made is nobody's.
      deps.tools.handedBack(session.id);
      return without(err instanceof Error ? err.message : String(err));
    }
  };
}

function directHostEnv({ platform, env }: CliHost, directHost: string): Record<string, string> {
  const given = Object.fromEntries(Object.entries(env).flatMap(([name, value]) => (name.toUpperCase() === 'NO_PROXY' && value !== undefined ? [[name, value] as const] : [])));
  const merged = withDirectHost(platform, given, directHost);
  return Object.fromEntries(Object.entries(merged).flatMap(([name, value]) => (value === undefined ? [] : [[name, value] as const])));
}
