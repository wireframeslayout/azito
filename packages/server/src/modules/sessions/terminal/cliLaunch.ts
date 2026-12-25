import { CLAUDE_LAUNCH_ENV } from '../../agents/claude/suggestionEnv';
import { flag, value, type ProgramLaunch } from '../../agents/WorkerLaunch';
import type { Session } from '../Session';
import type { CliToolsFiles } from './cliTools';

/**
 * The interactive `claude` that continues a conversation in a terminal, with the settings the chat had. `resume`: the
 * conversation's file exists. `command` is the program that is Claude Code.
 */
export function buildCliLaunch(session: Session, resume: boolean, command: string[], tools: CliToolsFiles | null): ProgramLaunch {
  const [file, ...leading] = command;
  return {
    kind: 'program',
    file,
    env: { ...CLAUDE_LAUNCH_ENV, ...(session.configDir ? { CLAUDE_CONFIG_DIR: session.configDir } : {}), ...tools?.env },
    args: [
      ...leading.map(value),
      flag(resume ? '--resume' : '--session-id'),
      flag(session.harnessSessionId),
      ...(session.permissionMode === 'bypassPermissions'
        ? [flag('--dangerously-skip-permissions')]
        : [flag('--permission-mode'), flag(session.permissionMode)]),
      ...(session.model ? [flag('--model'), value(session.model)] : []),
      ...(session.effort ? [flag('--effort'), flag(session.effort)] : []),
      // Added to the user's own servers. Both options take a list: each is followed by a flag or nothing.
      ...(tools ? [flag('--mcp-config'), value(tools.configFile), flag('--allowedTools'), value(tools.allowedTools.join(','))] : []),
    ],
  };
}
