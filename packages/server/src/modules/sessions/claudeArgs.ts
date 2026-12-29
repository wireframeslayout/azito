import type { Session } from './Session';
import type { StartMode } from './startMode';

function conversationArgs(session: Session, start: StartMode): string[] {
  if (start.kind === 'create') return ['--session-id', session.harnessSessionId];
  if (start.kind === 'resume') return ['--resume', session.harnessSessionId];
  return ['--resume', start.from, '--resume-session-at', start.at, '--fork-session', '--session-id', session.harnessSessionId];
}

/** The arguments of one start of `claude`. */
export function buildClaudeArgs(session: Session, start: StartMode, allowedTools: string[]): string[] {
  return [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
    '--permission-mode', session.permissionMode,
    ...conversationArgs(session, start),
    ...(session.model ? ['--model', session.model] : []),
    ...(session.effort ? ['--effort', session.effort] : []),
    ...(allowedTools.length > 0 ? ['--allowedTools', allowedTools.join(',')] : []),
    // A step asks its questions with `step_report`: no one watches its conversation to answer this tool.
    ...(session.forStep ? ['--disallowed-tools', 'AskUserQuestion'] : []),
  ];
}

/** What a running `claude` was started with that a setting can change: it differs, a new start is needed. */
export function launchSignature(session: Session): string {
  return JSON.stringify([session.model, session.effort, session.permissionMode, session.cwd, session.configDir]);
}

/** The signature of a running `claude` whose permission mode was changed: everything else stays as it was started. */
export function withPermissionMode(signature: string, permissionMode: Session['permissionMode']): string {
  const [model, effort, , cwd, configDir] = JSON.parse(signature) as unknown[];
  return JSON.stringify([model, effort, permissionMode, cwd, configDir]);
}
