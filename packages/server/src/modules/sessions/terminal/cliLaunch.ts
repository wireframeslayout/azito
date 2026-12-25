import { CLAUDE_LAUNCH_ENV } from '../../agents/claude/suggestionEnv';
import { flag, value, type ProgramLaunch } from '../../agents/WorkerLaunch';
import type { Session } from '../Session';

/**
 * The interactive `claude` that continues a conversation in a terminal, with the settings the chat had. `resume`: the
 * conversation's file exists. `command` is the program that is Claude Code. `namedConfigDir`: the folder an agent server's
 * own environment names, for a conversation with none of its own (a terminal there need not have that environment).
 */
export function buildCliLaunch(session: Session, resume: boolean, command: string[], namedConfigDir: string | null): ProgramLaunch {
  const configDir = session.configDir ?? namedConfigDir;
  const [file, ...leading] = command;
  return {
    kind: 'program',
    file,
    env: { ...CLAUDE_LAUNCH_ENV, ...(configDir ? { CLAUDE_CONFIG_DIR: configDir } : {}) },
    args: [
      ...leading.map(value),
      flag(resume ? '--resume' : '--session-id'),
      flag(session.harnessSessionId),
      ...(session.permissionMode === 'bypassPermissions'
        ? [flag('--dangerously-skip-permissions')]
        : [flag('--permission-mode'), flag(session.permissionMode)]),
      ...(session.model ? [flag('--model'), value(session.model)] : []),
      ...(session.effort ? [flag('--effort'), flag(session.effort)] : []),
    ],
  };
}
