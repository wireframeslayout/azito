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
const META = 'only displays information about the harness, so it cannot be set as an extra argument';
const CONFIG_SETTING = 'sets a codex setting AZITO controls, so it cannot be set as an extra argument';
const VALUE_HINT = 'If it is a value, write it as --name=value. 値として渡すなら `--名前=値` の形で書く';
const TILDE = 'A leading ~ is not expanded; write the full path. ~ は展開されないので、完全なパスで書く';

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
      '--allowed-tools': TOOLS,
      '--disallowedTools': TOOLS,
      '--disallowed-tools': TOOLS,
      '--tools': TOOLS,
      '--allow-dangerously-skip-permissions': PERMISSION,
      '--permission-prompts': PERMISSION,
      '--mcp-config': TOOLS,
      '--strict-mcp-config': TOOLS,
      '--bg': PROTOCOL,
      '--background': PROTOCOL,
      '--cloud': PROTOCOL,
      '--desktop': PROTOCOL,
      '--teleport': SESSION,
      '--remote-control': PROTOCOL,
      '--from-pr': SESSION,
      '--tmux': PROTOCOL,
      '--worktree': DIRECTORY_OR_OUTPUT,
      '--no-session-persistence': SESSION,
      '--replay-user-messages': PROTOCOL,
      '--json-schema': PROTOCOL,
      '--help': META,
      '--version': META,
    },
    shorts: {
      '-p': PROTOCOL,
      '-r': SESSION,
      '-c': SESSION,
      '-w': DIRECTORY_OR_OUTPUT,
      '-h': META,
      '-v': META,
    },
    words: {},
  },
  codex: {
    longs: {
      '--json': PROTOCOL,
      '--model': PROFILE_SETTING,
      '--sandbox': PERMISSION,
      '--dangerously-bypass-approvals-and-sandbox': PERMISSION,
      '--yolo': PERMISSION,
      '--ask-for-approval': PERMISSION,
      '--approve-for-me': PERMISSION,
      '--worktree': DIRECTORY_OR_OUTPUT,
      '--remote': PROTOCOL,
      '--cd': DIRECTORY_OR_OUTPUT,
      '--output-last-message': DIRECTORY_OR_OUTPUT,
      '--help': META,
      '--version': META,
    },
    shorts: {
      '-m': PROFILE_SETTING,
      '-s': PERMISSION,
      '-C': DIRECTORY_OR_OUTPUT,
      '-o': DIRECTORY_OR_OUTPUT,
      '-a': PERMISSION,
      '-h': META,
      '-V': META,
    },
    words: {
      resume: SUBCOMMAND,
      exec: SUBCOMMAND,
      e: SUBCOMMAND,
      review: SUBCOMMAND,
      fork: SUBCOMMAND,
      cloud: SUBCOMMAND,
      mcp: SUBCOMMAND,
      login: SUBCOMMAND,
      logout: SUBCOMMAND,
      apply: SUBCOMMAND,
    },
  },
};

const CODEX_CONFIG_EXACT = new Set([
  'model',
  'model_provider',
  'model_reasoning_effort',
  'sandbox_mode',
  'approval_policy',
]);
const CODEX_CONFIG_TREES = ['mcp_servers', 'sandbox_workspace_write'];

function forbiddenArgument(harness: ExecutionHarness, arg: string): ExtraArgsProblem | null {
  const rules = FORBIDDEN[harness];
  for (const [name, reason] of Object.entries(rules.longs)) {
    if (arg === name || arg.startsWith(`${name}=`)) return { argument: name, reason: `${reason}. ${VALUE_HINT}` };
  }
  for (const [name, reason] of Object.entries(rules.shorts)) {
    if (arg === name || (arg.startsWith(name) && arg.length > name.length)) return { argument: name, reason: `${reason}. ${VALUE_HINT}` };
  }
  for (const [name, reason] of Object.entries(rules.words)) {
    if (arg === name) return { argument: name, reason: `${reason}. ${VALUE_HINT}` };
  }
  return null;
}

function forbiddenCodexConfigKey(spec: string): string | null {
  const equals = spec.indexOf('=');
  const key = (equals >= 0 ? spec.slice(0, equals) : spec).trim();
  if (key === '') return null;
  if (CODEX_CONFIG_EXACT.has(key) || CODEX_CONFIG_TREES.some((root) => key === root || key.startsWith(`${root}.`))) return key;
  return null;
}

/** The `-c` / `--config` setting this argument carries, or names as the next argument. */
function codexConfigSpec(args: readonly string[], index: number): string | null {
  const arg = args[index]!;
  if (arg === '-c' || arg === '--config') return index + 1 < args.length ? args[index + 1]! : null;
  if (arg.startsWith('--config=')) return arg.slice('--config='.length);
  if (arg.startsWith('-c') && arg.length > 2) return arg.slice(2).replace(/^=/, '');
  return null;
}

/** Null when every argument can be stored for this harness; otherwise the first problem (without quoting values). */
export function checkExtraArgs(harness: ExecutionHarness, args: readonly string[]): ExtraArgsProblem | null {
  if (args.length > MAX_EXTRA_ARGS) return { reason: `At most ${MAX_EXTRA_ARGS} extra arguments are allowed` };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.length > MAX_EXTRA_ARG_LENGTH) return { reason: `An extra argument must be at most ${MAX_EXTRA_ARG_LENGTH} characters` };
    if (/[\r\n\0]/.test(arg)) return { reason: 'An extra argument must not contain a newline or NUL' };
    if (arg.startsWith('~')) return { reason: TILDE };
    if (harness === 'codex') {
      const spec = codexConfigSpec(args, i);
      if (spec !== null) {
        const key = forbiddenCodexConfigKey(spec);
        if (key !== null) return { argument: key, reason: CONFIG_SETTING };
      }
    }
    const forbidden = forbiddenArgument(harness, arg);
    if (forbidden) return forbidden;
  }
  return null;
}
