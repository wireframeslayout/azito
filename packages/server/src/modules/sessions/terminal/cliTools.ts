import fs from 'fs';
import path from 'path';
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

/** A new key for the conversation's window, in a file of its folder (which goes with the conversation). */
export type CliToolsFor = (session: Session) => CliToolsFiles;

export interface CliToolsDeps {
  tools: Pick<ConversationTools, 'cliGrant'>;
  /** `<data dir>/sessions`. */
  root: string;
  dbGeneration: number;
  guard: SecretFileGuard;
}

export function cliToolsFiles(deps: CliToolsDeps): CliToolsFor {
  return (session) => {
    const { mcpConfig, allowedTools, directHost } = deps.tools.cliGrant(session);
    const dir = sessionDir(deps.root, deps.dbGeneration, session.id);
    fs.mkdirSync(dir, { recursive: true, mode: 0o700 });
    const configFile = path.join(dir, 'cli-mcp.json');
    deps.guard.writeSecretFile(configFile, mcpConfig);
    return { configFile, allowedTools, directHost };
  };
}
