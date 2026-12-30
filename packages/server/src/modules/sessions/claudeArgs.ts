import type { Session } from './Session';
import type { StartMode } from './startMode';

function conversationArgs(session: Session, start: StartMode): string[] {
  if (start.kind === 'create') return ['--session-id', session.harnessSessionId];
  if (start.kind === 'resume') return ['--resume', session.harnessSessionId];
  return ['--resume', start.from, '--resume-session-at', start.at, '--fork-session', '--session-id', session.harnessSessionId];
}

/** `Bash` stays: tests and builds need it. What a step writes with it is found afterwards. */
const FILE_TOOLS = ['Edit', 'Write', 'NotebookEdit'];

/** A step asks its questions with `step_report`: no one watches its conversation to answer `AskUserQuestion`. */
const disallowedToolsOfStep = (session: Session): string => ['AskUserQuestion', ...(session.noFileTools ? FILE_TOOLS : [])].join(',');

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
    ...(session.forStep ? ['--disallowed-tools', disallowedToolsOfStep(session)] : []),
  ];
}

/** Last in the signature of a step's `claude`: it was started without the hub's key. A chat's signature has nothing there. */
const NO_HUB_KEY = 'no_hub_key';
/** In the signature of a `claude` started without the tools that write files. */
const NO_FILE_TOOLS = 'no_file_tools';

/** What a running `claude` was started with that a setting can change: it differs, a new start is needed. */
export function launchSignature(session: Session): string {
  return JSON.stringify([
    session.model, session.effort, session.permissionMode, session.cwd, session.configDir,
    ...(session.noFileTools ? [NO_FILE_TOOLS] : []), ...(session.forStep ? [NO_HUB_KEY] : []),
  ]);
}

/** The signature of a running `claude` whose permission mode was changed: everything else stays as it was started. */
export function withPermissionMode(signature: string, permissionMode: Session['permissionMode']): string {
  const [model, effort, , ...rest] = JSON.parse(signature) as unknown[];
  return JSON.stringify([model, effort, permissionMode, ...rest]);
}

/**
 * Whether a running `claude` has what the conversation is not to have: the key with which what a step waits for is answered
 * (a step's `claude` that an earlier version of the hub started), or the tools that write files.
 */
export function holdsMoreThanAllowed(session: Session, signature: string): boolean {
  const started = JSON.parse(signature) as unknown[];
  return (session.forStep && !started.includes(NO_HUB_KEY)) || (session.noFileTools && !started.includes(NO_FILE_TOOLS));
}
