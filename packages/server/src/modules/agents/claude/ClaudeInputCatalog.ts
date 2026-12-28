import { buildCommandSpec } from '../../../shared/exec/commandSpec';
import {
  INPUT_CATALOG_DROP_ENV,
  INPUT_CATALOG_MAX_OUTPUT_BYTES,
  INPUT_CATALOG_TIMEOUT_MS,
  InputCatalogError,
  claudeAgentEntrySchema,
  claudeCommandEntrySchema,
  claudeInitializeResultSchema,
  inputCatalogError,
  isRecord,
  normalizeInputCandidates,
  parseCatalogEntries,
  type ClaudeAgentEntry,
  type ClaudeCommandEntry,
  type IInputCatalog,
  type InputCandidate,
  type InputCatalogDeps,
  type InputCatalogTarget,
  type InputSurface,
  type RawInputCandidate,
} from '../InputCatalog';

/**
 * Slash commands that exist only in an interactive terminal, not in a headless `-p` chat. Verified on Claude Code 2.1.358,
 * where the conversation `init` event's `terminal_slash_commands` listed exactly these four; the initialize response does
 * not carry the field. A response that does carry `terminal_slash_commands` wins over this list.
 */
export const CLAUDE_TERMINAL_SLASH_COMMANDS: readonly string[] = ['doctor', 'color', 'focus', 'reload-plugins'];

export const CLAUDE_INPUT_CATALOG_ARGS: readonly string[] = [
  '-p',
  '--input-format', 'stream-json',
  '--output-format', 'stream-json',
  '--verbose',
  '--no-session-persistence',
  '--settings', '{"disableAllHooks":true}',
  '--strict-mcp-config',
];

const INITIALIZE_REQUEST_ID = 'azito-input-candidates-initialize';

export const CLAUDE_INITIALIZE_LINE = `${JSON.stringify({
  type: 'control_request',
  request_id: INITIALIZE_REQUEST_ID,
  request: { subtype: 'initialize' },
})}\n`;

function stringArray(value: unknown): readonly string[] | undefined {
  if (!Array.isArray(value) || !value.every((item) => typeof item === 'string')) return undefined;
  return value;
}

interface ParsedClaudeOutput {
  /** Sanitized to the fields this hub uses: account data is dropped here. */
  commands: ClaudeCommandEntry[];
  agents: ClaudeAgentEntry[];
  /** From the conversation `init` event, when the CLI sent one. */
  initTerminalCommands: readonly string[] | undefined;
  /** From the initialize response itself, when the CLI marks them there. */
  responseTerminalCommands: readonly string[] | undefined;
}

export function parseClaudeCatalogOutput(stdout: string): ParsedClaudeOutput {
  let result: { commands: unknown[]; agents?: unknown[]; terminal_slash_commands?: string[] } | null = null;
  let initTerminalCommands: readonly string[] | undefined;
  let responseTerminalCommands: readonly string[] | undefined;
  for (const rawLine of stdout.split('\n')) {
    const line = rawLine.trim();
    if (line === '') continue;
    let value: unknown;
    try {
      value = JSON.parse(line);
    } catch {
      // Never echo the line: it may carry account information.
      throw new InputCatalogError('invalid_response', 'The claude response was not JSON');
    }
    if (!isRecord(value)) throw new InputCatalogError('invalid_response', 'The claude response was not an object');
    const directMarker = stringArray(value.terminal_slash_commands);
    if (value.type === 'system' && value.subtype === 'init') {
      if (directMarker !== undefined) initTerminalCommands = directMarker;
      continue;
    }
    if (value.type !== 'control_response') continue;
    const response = value.response;
    if (!isRecord(response)) throw new InputCatalogError('invalid_response', 'The claude initialize response was empty');
    if (response.subtype === 'error') throw new InputCatalogError('invalid_response', 'The claude initialize request failed');
    if (!isRecord(response.response)) throw new InputCatalogError('invalid_response', 'The claude initialize response had no result');
    const parsed = claudeInitializeResultSchema.safeParse(response.response);
    if (!parsed.success) throw new InputCatalogError('invalid_response', 'The claude initialize response was not the expected shape');
    result = parsed.data;
    if (parsed.data.terminal_slash_commands !== undefined) responseTerminalCommands = parsed.data.terminal_slash_commands;
  }
  if (result === null) throw new InputCatalogError('invalid_response', 'The claude response had no initialize result');
  return {
    commands: parseCatalogEntries(result.commands, claudeCommandEntrySchema),
    agents: parseCatalogEntries(result.agents ?? [], claudeAgentEntrySchema),
    initTerminalCommands,
    responseTerminalCommands,
  };
}

export function claudeCandidatesFromOutput(stdout: string, surface: InputSurface): InputCandidate[] {
  const { commands, agents, initTerminalCommands, responseTerminalCommands } = parseClaudeCatalogOutput(stdout);
  const commandRaws = commands.map((entry): RawInputCandidate => ({
    trigger: '/',
    kind: 'command',
    name: entry.name,
    description: entry.description,
    argumentHint: entry.argumentHint,
    aliases: entry.aliases,
    source: entry.source,
    builtin: entry.builtin,
  }));
  const agentRaws = agents.map((entry): RawInputCandidate => ({
    trigger: '@',
    kind: 'agent',
    name: entry.name,
    description: entry.description,
  }));
  const candidates = normalizeInputCandidates([...commandRaws, ...agentRaws]);
  if (surface !== 'chat') return candidates;
  const terminal = new Set(responseTerminalCommands ?? initTerminalCommands ?? CLAUDE_TERMINAL_SLASH_COMMANDS);
  return candidates.filter((candidate) => candidate.trigger !== '/' || !terminal.has(candidate.name));
}

export class ClaudeInputCatalog implements IInputCatalog {
  /** Claude lists its own `/` commands; the definitions only override them. */
  readonly appendsFileCommands = false;

  constructor(private readonly deps: InputCatalogDeps) {}

  async list(target: InputCatalogTarget): Promise<InputCandidate[]> {
    const spec = buildCommandSpec('claude', [...CLAUDE_INPUT_CATALOG_ARGS], {
      cwd: target.cwd,
      dropEnv: [...INPUT_CATALOG_DROP_ENV],
      ...(target.configDir === null ? {} : { env: { CLAUDE_CONFIG_DIR: target.configDir } }),
      stdin: CLAUDE_INITIALIZE_LINE,
      timeoutMs: INPUT_CATALOG_TIMEOUT_MS,
      maxOutputBytes: INPUT_CATALOG_MAX_OUTPUT_BYTES,
    });
    let result;
    try {
      result = await this.deps.transportFactory.getTransport(target.server).run(spec);
    } catch (err) {
      throw inputCatalogError(err, 'claude');
    }
    if (result.exitCode !== 0) throw new InputCatalogError('exit_code', `claude ended with exit code ${result.exitCode}`);
    return claudeCandidatesFromOutput(result.stdout, target.surface);
  }
}
