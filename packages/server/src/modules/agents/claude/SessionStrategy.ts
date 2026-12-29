import type { ISessionStrategy, RespawnConversation, RespawnLaunchTarget } from '../SessionStrategy';
import type { ServerConfig } from '../../servers/Server';
import type { TransportFactory } from '../../servers/transport/TransportFactory';
import { wakePathOf } from '../../../shared/terminalMessaging';
import { findFilesByMtime, SESSION_SCAN_BUDGET_MS } from '../sessionScanUtils';
import { pathApiFor } from '../../../shared/os/hostPath';
import type { WorkerLaunch } from '../WorkerLaunch';
import { buildClaudeAttachLaunch, buildClaudeLaunch } from './launchCommand';
import { claudeProjectDirNames } from './projectDirName';
import { claudeConfigDirOf, type LocalAgentHomes } from '../agentHomes';

export class ClaudeSessionStrategy implements ISessionStrategy {
  readonly supportsSession = true;
  readonly needsPostLaunchScan = false;
  /** Claude creates the conversation file at the first message, so a window never typed into has an id but no file (#542). */
  readonly conversationLogAgentType = 'claude';

  constructor(
    private transportFactory: TransportFactory,
    private localHomes: LocalAgentHomes,
    private isReservedConversation: (sessionId: string) => boolean,
  ) {}

  buildNewSessionArgs(sessionId: string): string[] {
    return ['--session-id', sessionId];
  }

  buildResumeArgs(sessionId: string): string[] {
    // `--resume <id>` resumes that session. Combining `--session-id` with
    // `--resume` is rejected by current Claude Code ("--session-id can only be
    // used with --continue or --resume if --fork-session is also specified"),
    // which made every follow-up into a closed/sleeping window exit at launch.
    return ['--resume', sessionId];
  }

  buildRespawnLaunch(agentSessionId: string | null, model: string | null, extraArgs: string | null, blockMcp: boolean, messagingEnabled: boolean, conversation: RespawnConversation = 'resume', attachId: string | null = null, target: RespawnLaunchTarget | null = null): WorkerLaunch {
    // `attach`: the daemon holds the conversation, so the launch is its client — no flags of a new claude process.
    if (conversation === 'attach' && (attachId || agentSessionId)) {
      return buildClaudeAttachLaunch(attachId || agentSessionId!.slice(0, 8));
    }
    const wakesBySocket = target !== null && wakePathOf({
      platform: target.platform, serverType: target.serverType, workerType: 'claude', ownerType: target.ownerType,
    }) === 'claude_socket';
    return buildClaudeLaunch({ model, extraArgs, blockMcp, messagingEnabled: messagingEnabled && wakesBySocket }, agentSessionId, conversation === 'new');
  }

  async scanSessionId(server: ServerConfig, workingDirectory: string | null, afterTimestamp?: Date): Promise<string | null> {
    if (!workingDirectory) return null;
    const files = this.transportFactory.getFileOps(server);
    const configDir = await claudeConfigDirOf(files, server.type === 'local', this.localHomes);
    const deadline = Date.now() + SESSION_SCAN_BUDGET_MS;
    const found = [];
    for (const dirName of claudeProjectDirNames(files.platform, workingDirectory)) {
      const projectDir = pathApiFor(files.platform).join(configDir, 'projects', dirName);
      for (const file of await findFilesByMtime(files, projectDir, (name) => name.endsWith('.jsonl'), afterTimestamp, deadline)) found.push(file);
    }
    const newestFirst = found.sort((a, b) => b.mtimeMs - a.mtimeMs);
    for (const file of newestFirst) {
      const id = file.path.match(/([0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12})\.jsonl$/i)?.[1];
      if (!id) return null;
      if (!this.isReservedConversation(id)) return id;
    }
    return null;
  }
}
