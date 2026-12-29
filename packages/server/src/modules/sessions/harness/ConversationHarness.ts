import type { IFileOps } from '../../../shared/fs/fileOps';
import type { ServerConfig } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { AppliedSettings } from '../appliedSettings';
import type { ClaudeFolderOf } from '../claudeFolder';
import type { HarnessProcesses, HostHarness } from '../host/harness/HostHarness';
import type { PermissionMode, Session } from '../Session';
import type { StartMode } from '../startMode';

export interface RecordFolderDeps {
  transportFactory: TransportFactory;
  claudeFolder: ClaudeFolderOf;
}

/** What the hub asks of the harness a conversation runs on. Nothing here is the same for every harness. */
export interface ConversationHarness {
  /** As `sessions.harness` names it. */
  name: string;
  /** As the user is told of it. */
  label: string;
  processes: HarnessProcesses;
  host(command: string[]): HostHarness;
  launchArgs(session: Session, start: StartMode, allowedTools: string[]): string[];
  settings: {
    /** What a running one was started with that a setting can change. */
    signature(session: Session): string;
    withPermissionMode(signature: string, mode: PermissionMode): string;
    applied(signature: string): AppliedSettings;
  };
  /** Rejects with the reason when what is installed on an agent server cannot hold a conversation. */
  assertServerReady(files: IFileOps, prefix: string, serverName: string): Promise<void>;
  records: {
    /** The reader of the transcripts that reads its conversations. */
    agent: string;
    /** The folder a conversation is kept under; `configDir`: the one the conversation names. */
    folderOf(deps: RecordFolderDeps, server: ServerConfig, configDir: string | null): Promise<string>;
    /** How a message calls that folder when the conversation names none. */
    folderNoun: string;
  };
}
