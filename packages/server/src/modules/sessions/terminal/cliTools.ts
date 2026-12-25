import fs from 'fs';
import path from 'path';
import { isSafeForCmd } from '../../agents/WorkerLaunch';
import type { SecretFileGuard } from '../../../shared/os/secretFileGuard';
import { sessionDir } from '../../../shared/sessionRunner/sessionFiles';
import type { ConversationTools } from '../ConversationTools';
import type { Session } from '../Session';

/** What a CLI is started with to reach the hub's tools. */
export interface CliToolsFiles {
  /** The `--mcp-config` file. It holds the key. */
  configFile: string;
  allowedTools: string[];
  directHost: string;
}

/**
 * A new key for the conversation's window, in a file of its folder (which goes with the conversation). Null when that could
 * not be prepared: the hub's tools are never why a CLI does not open. The reason is logged.
 */
export type CliToolsFor = (session: Session) => CliToolsFiles | null;

export interface CliToolsDeps {
  tools: Pick<ConversationTools, 'cliGrant' | 'handedBack'>;
  /** `<data dir>/sessions`. */
  root: string;
  dbGeneration: number;
  guard: SecretFileGuard;
  /** The hub's own, where the conversation is. */
  platform: NodeJS.Platform;
  warn(message: string): void;
}

export function cliToolsFiles(deps: CliToolsDeps): CliToolsFor {
  return (session) => {
    const without = (why: string): null => {
      deps.warn(`[sessions] conversation ${session.id}: its CLI is opened without the hub's tools: ${why}`);
      return null;
    };
    const dir = sessionDir(deps.root, deps.dbGeneration, session.id);
    const configFile = path.join(dir, 'cli-mcp.json');
    // Windows starts the CLI as a program, often a `.cmd` shim: cmd.exe would read such characters of the path again.
    if (deps.platform === 'win32' && !isSafeForCmd(configFile)) return without(`cmd.exe cannot be given the path ${configFile}`);
    try {
      const { mcpConfig, allowedTools, directHost } = deps.tools.cliGrant(session);
      fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
      deps.guard.writeSecretFile(configFile, mcpConfig);
      return { configFile, allowedTools, directHost };
    } catch (err) {
      // A key that may have been made is nobody's.
      deps.tools.handedBack(session.id);
      return without(err instanceof Error ? err.message : String(err));
    }
  };
}
