import { CLAUDE_LAUNCH_ENV } from '../../agents/claude/suggestionEnv';
import { flag, value, type ProgramLaunch } from '../../agents/WorkerLaunch';
import { withDirectHost } from '../host/runnerEnv';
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
    env: { ...CLAUDE_LAUNCH_ENV, ...(session.configDir ? { CLAUDE_CONFIG_DIR: session.configDir } : {}), ...(tools ? directHostEnv(tools.directHost) : {}) },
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

/** The hub is not to be asked through a proxy of the user: the request carries the key. */
function directHostEnv(host: string): Record<string, string> {
  const mine = Object.fromEntries(Object.entries(process.env).flatMap(([name, set]) => (name.toUpperCase() === 'NO_PROXY' && set !== undefined ? [[name, set] as const] : [])));
  return Object.fromEntries(Object.entries(withDirectHost(process.platform, mine, host)).filter((e): e is [string, string] => e[1] !== undefined));
}
