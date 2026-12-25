import { CLAUDE_LAUNCH_ENV } from '../../agents/claude/suggestionEnv';
import { flag, value, type ProgramLaunch } from '../../agents/WorkerLaunch';
import type { Session } from '../Session';

/**
 * The interactive `claude` that continues a conversation in a terminal, with the settings the chat had. `resume`: the
 * conversation's file exists. `command` is the program that is Claude Code.
 */
export function buildCliLaunch(session: Session, resume: boolean, command: string[]): ProgramLaunch {
  const [file, ...leading] = command;
  return {
    kind: 'program',
    file,
    env: { ...CLAUDE_LAUNCH_ENV, ...(session.configDir ? { CLAUDE_CONFIG_DIR: session.configDir } : {}) },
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
