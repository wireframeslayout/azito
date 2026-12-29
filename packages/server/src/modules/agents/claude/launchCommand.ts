import { shellQuote } from '../../../shared/shellQuote';
import type { LaunchOptions } from '../AgentProvider';
import { extraArgValues, flag, raw, splitCommandLine, value, type LaunchArg, type ProgramLaunch } from '../WorkerLaunch';
import { CLAUDE_LAUNCH_ENV } from './suggestionEnv';

/**
 * `--strict-mcp-config` (Issue #28 design v3 §3): a task worker's tmux pane
 * inherits the operator's `~/.claude/settings.json`, whose `azt-mcp` MCP
 * server config carries the operator's full-power `AZITO_UI_TOKEN` (see
 * harness/skills/azt-mcp) — without this flag, an untrusted-input task could
 * reach that MCP server and, through it, the UI-token-authenticated API
 * surface. Measured (not assumed): task workers never actually use MCP
 * tools, only the operator's own interactive Claude Code session does, so
 * this is safe to add unconditionally, not gated behind AZITO_SCOPED_AUTH —
 * see AGENTS.md's Issue #28 Phase A scope note. Deliberately claude-only:
 * `--strict-mcp-config` is a claude-cli-specific flag, and adding it to
 * codex/generic worker launches would just be an unrecognized argument.
 */
const STRICT_MCP_CONFIG_FLAG = '--strict-mcp-config';

/** Claude Code's setting that lets other sessions on the same OS user send it notices without asking. */
export const CLAUDE_MESSAGING_SETTINGS = JSON.stringify({ crossSessionInbound: 'accept' });

/** The `--settings` option that turns on {@link CLAUDE_MESSAGING_SETTINGS}. */
export function claudeMessagingArgs(): LaunchArg[] {
  return [flag('--settings'), value(CLAUDE_MESSAGING_SETTINGS)];
}

/** Whether a running `claude`'s arguments carry settings that accept notices from other sessions without asking. */
export function acceptsCrossSessionInbound(args: readonly string[]): boolean {
  const values = args.flatMap((word, i) => {
    if (word === '--settings') return args[i + 1] === undefined ? [] : [args[i + 1]];
    return word.startsWith('--settings=') ? [word.slice('--settings='.length)] : [];
  });
  return values.some((text) => {
    try {
      return (JSON.parse(text) as { crossSessionInbound?: unknown } | null)?.crossSessionInbound === 'accept';
    } catch {
      return false; // a settings file, which is not looked into
    }
  });
}

/** Whether an argument already is `--settings` (with its value as the next word) or `--settings=...`. */
export function hasClaudeSettingsArg(args: readonly string[]): boolean {
  return args.some((word) => word === '--settings' || word.startsWith('--settings='));
}

/**
 * Whether a command line or an extra-arguments string already names `--settings` (as `--settings x` or `--settings=x`).
 * Words are split the same way `splitCommandLine` does, so a quoted `'--settings'` is seen too. A string that cannot be
 * split is treated as already carrying one: adding another option to a line whose words are unclear is not safe.
 */
export function hasClaudeSettingsOption(text: string | null | undefined): boolean {
  const trimmed = text?.trim() ?? '';
  if (trimmed === '') return false;
  let words: string[];
  try {
    words = splitCommandLine(trimmed);
  } catch {
    return true;
  }
  return hasClaudeSettingsArg(words);
}

/** The messaging arguments for a launch that already carries `existingArgs`, or none when off or when it has `--settings`. */
export function claudeMessagingArgsFor(messagingEnabled: boolean, existingArgs: string | null | undefined): LaunchArg[] {
  return messagingEnabled && !hasClaudeSettingsOption(existingArgs) ? claudeMessagingArgs() : [];
}

/**
 * Adds the messaging option to a Claude command line (launch-agent receives the command as one line). The option is
 * the one {@link buildClaudeLaunch} adds to a program launch, through the same {@link claudeMessagingArgsFor}.
 */
export function withClaudeMessagingSettings(command: string, messagingEnabled: boolean): string {
  const args = claudeMessagingArgsFor(messagingEnabled, command);
  if (args.length === 0) return command;
  const option = args.map((arg) => (arg.kind === 'value' ? shellQuote(arg.text) : arg.text)).join(' ');
  return `${command} ${option}`;
}

/**
 * `claude` started fresh, or resumed when `agentSessionId` is given (`claude --resume <id> ...`; a new session's id is added by the caller).
 * With `startNew`, the given id is the one the new conversation is created under (`claude --session-id <id> ...`): for an id whose
 * conversation was never written (Claude creates the file at the first message).
 */
export function buildClaudeLaunch({ model, extraArgs, blockMcp = true, messagingEnabled = false }: LaunchOptions, agentSessionId: string | null = null, startNew = false): ProgramLaunch {
  return {
    kind: 'program',
    file: 'claude',
    env: CLAUDE_LAUNCH_ENV,
    args: [
      ...(agentSessionId ? [flag(startNew ? '--session-id' : '--resume'), flag(agentSessionId)] : []),
      flag('--dangerously-skip-permissions'),
      ...(blockMcp ? [flag(STRICT_MCP_CONFIG_FLAG)] : []),
      ...(model ? [flag('--model'), value(model)] : []),
      ...claudeMessagingArgsFor(messagingEnabled, extraArgs),
      ...(agentSessionId ? resumeExtraArgs(extraArgs) : extraArgValues(extraArgs)),
    ],
  };
}

/** A resumed launch has always carried `extraArgs` in the line as the user wrote it (the fresh one quotes each word): kept as it was. */
function resumeExtraArgs(extraArgs: string | null | undefined): LaunchArg[] {
  return extraArgs?.trim() ? [raw(extraArgs.trim())] : [];
}

/**
 * `claude attach <id>` opens a conversation the Claude Code daemon is already running, as its client (Issue #639 —
 * `--resume` of a daemon-held conversation is refused with "That session is running in the background"). Deliberately
 * bare of the flags that shape a NEW claude process (`--dangerously-skip-permissions`, `--model`,
 * `--strict-mcp-config`): they are meaningless or refused for a client of a conversation the daemon already runs with
 * its own settings. Consequence: the MCP blocking of #471 does NOT apply through this launch — the conversation runs
 * with whatever the daemon started it with. When AZITO itself first started the conversation, the daemon inherited the
 * launch flags of that start (including the MCP blocking ones; both sides unconfirmed on real versions); when the user
 * started it elsewhere, it keeps theirs. The `CLAUDE_LAUNCH_ENV` still rides on the line (same as every other claude
 * launch, #648) so the CLIENT this pane starts does not offer prompt suggestions — whether the daemon side honours it
 * is unconfirmed.
 */
export function buildClaudeAttachLaunch(attachId: string): ProgramLaunch {
  return {
    kind: 'program',
    file: 'claude',
    env: CLAUDE_LAUNCH_ENV,
    args: [flag('attach'), flag(attachId)],
  };
}

export function buildClaudeHeadlessCommand(model: string): string {
  const modelFlag = ` --model ${shellQuote(model)}`;
  return `claude -p${modelFlag}`;
}
