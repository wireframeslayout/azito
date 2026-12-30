import type { IFileOps } from '../../../shared/fs/fileOps';
import type { EnsureClaudeTrustResult } from '../../agents/claude/ensureClaudeTrust';
import type { ProgramLaunch } from '../../agents/WorkerLaunch';
import type { IServerTransport } from '../../servers/transport/ServerTransport';
import type { ServerConfig } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import type { AppliedSettings } from '../appliedSettings';
import type { ClaudeFolder, ClaudeFolderOf } from '../claudeFolder';
import type { HarnessProcesses, HostHarness } from '../host/harness/HostHarness';
import type { Answer, PendingRequest } from '../requests/PendingRequest';
import type { Reply } from '../requests/answers';
import type { SessionAllowanceItem } from '../requests/sessionAllowance';
import type { PermissionMode, Session } from '../Session';
import type { StartMode } from '../startMode';
import type { CliLaunchTarget } from '../terminal/cliLaunch';
import type { CliToolsFiles } from '../terminal/cliTools';

export interface RecordFolderDeps {
  transportFactory: TransportFactory;
  claudeFolder: ClaudeFolderOf;
}

/** How the harness's permission requests and questions are answered. */
export interface HarnessRequests {
  /** The command or path a permission request is about, as it was written; null when the input names neither. */
  subjectOf(input: Record<string, unknown>): string | null;
  /** Checks an answer against what was asked and turns it into what the harness is told. */
  replyTo(request: PendingRequest, answer: Answer): Reply;
  /** The answer that allows a request by what was allowed before; null when not all it needs was. */
  allowedBefore(request: PendingRequest, input: Record<string, unknown>, granted: ReadonlySet<string>): Record<string, unknown> | null;
  /** What "allow for this conversation" would apply: whether it can be chosen, and what to say of it (null: it cannot be said). */
  allowance(suggestions: Record<string, unknown>[]): { canAllow: boolean; items: SessionAllowanceItem[] | null };
}

/** The interactive CLI of a harness, in a terminal window. */
export interface HarnessTerminal {
  /** What the window's row records as running in it. */
  workerType: string;
  /** The program that continues the conversation; `resume`: its file exists. */
  launch(
    session: Session, resume: boolean, command: string[], tools: CliToolsFiles | null, folder: ClaudeFolder, target: CliLaunchTarget,
  ): ProgramLaunch;
  /** Where the server keeps a conversation that names no folder of its own. */
  folderOf(deps: Pick<RecordFolderDeps, 'claudeFolder'>, server: ServerConfig): Promise<ClaudeFolder>;
  /** Has the folder accepted in the file the CLI reads. */
  trustFolder(transport: IServerTransport, folder: string, configDir: string | null): Promise<EnsureClaudeTrustResult>;
}

/** What the hub asks of the harness a conversation runs on. Nothing here is the same for every harness. */
export interface ConversationHarness {
  /** As `sessions.harness` names it. */
  name: string;
  /** As the user is told of it. */
  label: string;
  processes: HarnessProcesses;
  /** An agent from before harness names runs it: no agent is asked whether it can. */
  everyAgentRunsIt: boolean;
  /** Absent: the harness has no CLI, and its conversations are not opened in a terminal. */
  terminal?: HarnessTerminal;
  host(command: string[]): HostHarness;
  requests: HarnessRequests;
  launchArgs(session: Session, start: StartMode, allowedTools: string[]): string[];
  settings: {
    /** What a running one was started with that a setting can change. */
    signature(session: Session): string;
    withPermissionMode(signature: string, mode: PermissionMode): string;
    applied(signature: string): AppliedSettings;
    /** Whether a running one has what its conversation is not to have: a key to the hub, or tools that write files. */
    holdsMoreThanAllowed(session: Session, signature: string): boolean;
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
