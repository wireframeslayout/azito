import { claudeMessagingArgs, hasClaudeSettingsArg } from '../../agents/claude/launchCommand';
import { wakePathOf } from '../../../shared/terminalMessaging';
import { CLAUDE_LAUNCH_ENV } from '../../agents/claude/suggestionEnv';
import { flag, value, type ProgramLaunch } from '../../agents/WorkerLaunch';
import type { ClaudeFolder } from '../claudeFolder';
import { SessionError, type Session } from '../Session';
import { ISOLATION_MASKED_ENV } from '../../../shared/auth/isolationMaskedEnv';
import type { CliToolsFiles } from './cliTools';

/**
 * The interactive `claude` that continues a conversation in a terminal, with the settings the chat had. `resume`: the
 * conversation's file exists. `command` is the program that is Claude Code. `folder`: where the server keeps a conversation
 * that names no folder of its own.
 *
 * Where neither the conversation nor an agent's environment names one, the CLI is started WITHOUT `CLAUDE_CONFIG_DIR`, as the
 * chat's `claude` is: naming the default folder is not the same as naming none (Claude Code then reads
 * `<folder>/.claude.json` instead of `~/.claude.json`: another sign-in, other trusted folders and MCP servers).
 */
/** The host and owner a CLI window is started on; the messaging setting is only added where a terminal notice can arrive. */
export interface CliLaunchTarget {
  platform: NodeJS.Platform | null;
  serverType: string;
  ownerType?: string | null;
}

export function buildCliLaunch(
  session: Session, resume: boolean, command: string[], tools: CliToolsFiles | null, folder: Pick<ClaudeFolder, 'named' | 'inherited' | 'asProgram'>,
  target: CliLaunchTarget,
): ProgramLaunch {
  const [file, ...leading] = command;
  const configDir = session.configDir ?? folder.named;
  const messagingEnabled = session.messagingEnabled && wakePathOf({
    platform: target.platform, serverType: target.serverType, workerType: 'claude', ownerType: target.ownerType,
  }) === 'claude_socket';
  if (configDir === null && folder.asProgram && folder.inherited !== null) {
    throw new SessionError(409, 'config_dir_differs', 'This conversation is kept in the default folder of Claude Code, but its CLI would get another one (CLAUDE_CONFIG_DIR, set as an environment variable of the user or the machine, or where the hub or agent was started): it is not opened');
  }
  return {
    kind: 'program',
    file,
    // A step must not have the key with which what it waits for is answered, whatever the window it is started in has.
    env: { ...CLAUDE_LAUNCH_ENV, ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}), ...tools?.env, ...(session.forStep && ISOLATION_MASKED_ENV) },
    ...(configDir === null ? { unsetEnv: ['CLAUDE_CONFIG_DIR'] } : {}),
    args: [
      ...leading.map(value),
      flag(resume ? '--resume' : '--session-id'),
      flag(session.harnessSessionId),
      ...(session.permissionMode === 'bypassPermissions'
        ? [flag('--dangerously-skip-permissions')]
        : [flag('--permission-mode'), flag(session.permissionMode)]),
      ...(session.model ? [flag('--model'), value(session.model)] : []),
      ...(session.effort ? [flag('--effort'), flag(session.effort)] : []),
      ...(messagingEnabled && !hasClaudeSettingsArg(leading) ? claudeMessagingArgs() : []),
      // Added to the user's own servers. Both options take a list: each is followed by a flag or nothing.
      ...(tools ? [flag('--mcp-config'), value(tools.configFile), flag('--allowedTools'), value(tools.allowedTools.join(','))] : []),
    ],
  };
}
