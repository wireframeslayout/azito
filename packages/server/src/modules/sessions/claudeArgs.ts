import type { Session } from './Session';

/** The arguments of one start of `claude`. `resume`: the conversation's file exists, so it is continued, not created. */
export function buildClaudeArgs(session: Session, resume: boolean, allowedTools: string[]): string[] {
  return [
    '-p',
    '--input-format', 'stream-json',
    '--output-format', 'stream-json',
    '--verbose',
    '--include-partial-messages',
    '--permission-prompt-tool', 'stdio',
    '--permission-mode', session.permissionMode,
    resume ? '--resume' : '--session-id', session.harnessSessionId,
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
