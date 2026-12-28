import type { ExecutionHarness } from '@azito/contract';

export const MAX_EXTRA_ARGS = 32;
export const MAX_EXTRA_ARG_LENGTH = 1000;

/** A refused extra argument: for a forbidden option `argument` is its name only, never the value. */
export interface ExtraArgsProblem {
  argument?: string;
  reason: string;
}

const PROTOCOL = 'controls how AZITO starts or reads the harness, so it cannot be set as an extra argument';
const SESSION = 'controls which conversation the harness runs, so it cannot be set as an extra argument';
const PROFILE_SETTING = 'is set by the execution profile, so it cannot be set as an extra argument';
const PERMISSION = 'controls permissions, which the execution profile sets';
const TOOLS = 'controls tools or MCP servers, so it cannot be set as an extra argument';
const SUBCOMMAND = 'selects a harness subcommand AZITO controls, so it cannot be set as an extra argument';
const DIRECTORY_OR_OUTPUT = 'controls the working directory or output AZITO reads, so it cannot be set as an extra argument';

interface ForbiddenRules {
  longs: Readonly<Record<string, string>>;
  shorts: Readonly<Record<string, string>>;
  words: Readonly<Record<string, string>>;
}

const FORBIDDEN: Record<ExecutionHarness, ForbiddenRules> = {
  claude: {
    longs: {
      '--print': PROTOCOL,
      '--input-format': PROTOCOL,
      '--output-format': PROTOCOL,
      '--verbose': PROTOCOL,
      '--include-partial-messages': PROTOCOL,
      '--resume': SESSION,
      '--continue': SESSION,
      '--session-id': SESSION,
      '--fork-session': SESSION,
      '--resume-session-at': SESSION,
      '--model': PROFILE_SETTING,
      '--effort': PROFILE_SETTING,
      '--permission-mode': PERMISSION,
      '--dangerously-skip-permissions': PERMISSION,
      '--permission-prompt-tool': PERMISSION,
      '--allowedTools': TOOLS,
      '--mcp-config': TOOLS,
      '--strict-mcp-config': TOOLS,
    },
    shorts: { '-p': PROTOCOL, '-r': SESSION, '-c': SESSION },
    words: {},
  },
  codex: {
    longs: {
      '--json': PROTOCOL,
      '--model': PROFILE_SETTING,
      '--sandbox': PERMISSION,
      '--dangerously-bypass-approvals-and-sandbox': PERMISSION,
      '--cd': DIRECTORY_OR_OUTPUT,
      '--output-last-message': DIRECTORY_OR_OUTPUT,
    },
    shorts: { '-m': PROFILE_SETTING, '-s': PERMISSION, '-C': DIRECTORY_OR_OUTPUT, '-o': DIRECTORY_OR_OUTPUT },
    words: { resume: SUBCOMMAND, exec: SUBCOMMAND },
  },
};

function forbiddenArgument(harness: ExecutionHarness, arg: string): ExtraArgsProblem | null {
  const rules = FORBIDDEN[harness];
  for (const [name, reason] of Object.entries(rules.longs)) {
    if (arg === name || arg.startsWith(`${name}=`)) return { argument: name, reason };
  }
  for (const [name, reason] of Object.entries(rules.shorts)) {
    if (arg === name || (arg.startsWith(name) && arg.length > name.length)) return { argument: name, reason };
  }
  for (const [name, reason] of Object.entries(rules.words)) {
    if (arg === name) return { argument: name, reason };
  }
  return null;
}

/** Null when every argument can be stored for this harness; otherwise the first problem (without quoting values). */
export function checkExtraArgs(harness: ExecutionHarness, args: readonly string[]): ExtraArgsProblem | null {
  if (args.length > MAX_EXTRA_ARGS) return { reason: `At most ${MAX_EXTRA_ARGS} extra arguments are allowed` };
  for (const arg of args) {
    if (arg.length > MAX_EXTRA_ARG_LENGTH) return { reason: `An extra argument must be at most ${MAX_EXTRA_ARG_LENGTH} characters` };
    if (/[\r\n\0]/.test(arg)) return { reason: 'An extra argument must not contain a newline or NUL' };
    const forbidden = forbiddenArgument(harness, arg);
    if (forbidden) return forbidden;
  }
  return null;
}
