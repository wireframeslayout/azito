import { z } from 'zod';
import type { ServerConfig } from '../servers/Server';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { AgentHostOutdatedError, AgentRunOutdatedError } from '../servers/transport/agentHostProtocol';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { CommandOutputLimitError, CommandSpawnError, CommandTimeoutError } from '../../shared/exec/commandSpec';

export const INPUT_CATALOG_TIMEOUT_MS = 15_000;
export const INPUT_CATALOG_MAX_OUTPUT_BYTES = 2 * 1024 * 1024;
export const MAX_INPUT_CANDIDATES = 2000;
export const MAX_INPUT_NAME_LENGTH = 200;
export const MAX_INPUT_DESCRIPTION_LENGTH = 1000;
const MAX_INPUT_ARGUMENT_HINT_LENGTH = 200;
const MAX_INPUT_ALIASES = 50;
const MAX_INPUT_OPTIONS = 100;
export const MAX_INPUT_OPTION_INSERT_LENGTH = 4000;
/** Variables of the hub or agent that the harness run must not inherit (Claude and Codex alike). */
export const INPUT_CATALOG_DROP_ENV: readonly string[] = ['AZITO_*', 'CLAUDECODE', 'CLAUDE_CODE_*', 'CLAUDE_CONFIG_DIR', 'MISAO_*'];

export type InputTrigger = '/' | '$' | '@';
export type InputCandidateKind = 'command' | 'skill' | 'agent';
export type InputCandidateSource = 'builtin' | 'project' | 'user' | 'plugin';

export interface InputCandidateOption {
  value: string;
  label: string;
  description?: string;
  insert: string;
}

export interface InputCandidate {
  trigger: InputTrigger;
  kind: InputCandidateKind;
  name: string;
  insert: string;
  description?: string;
  argumentHint?: string;
  aliases?: string[];
  source?: InputCandidateSource;
  options?: InputCandidateOption[];
}

/** A chat hides commands that only work in a terminal; a window keeps them. */
export type InputSurface = 'chat' | 'window';

export interface InputCatalogTarget {
  server: ServerConfig;
  cwd: string;
  configDir: string | null;
  surface: InputSurface;
}

export interface InputCatalogDeps {
  transportFactory: TransportFactory;
}

export interface IInputCatalog {
  /** The harness has no list of its own `/` commands: the definitions' `/` commands are added beside its candidates. */
  readonly appendsFileCommands: boolean;
  list(target: InputCatalogTarget): Promise<InputCandidate[]>;
}

/** One command of the hub's command definitions (`ChatCommandLoader`), overlaid on the harness's candidates. */
export interface InputCatalogOverlay {
  name: string;
  description?: string;
  options?: InputCandidateOption[];
  /** Offered even when the harness does not list it: a command the user defined. */
  userDefined?: boolean;
}

/** A reason the catalog cannot be read (`state: 'unavailable'`). No response body ever goes into the message. */
export class InputCatalogError extends Error {
  constructor(readonly reason: string, message: string) {
    super(message);
    this.name = 'InputCatalogError';
  }
}

/** Maps a failure of `transport.run` to the catalog's failure. The program's output is never kept: it can carry account data. */
export function inputCatalogError(err: unknown, harness: string): InputCatalogError {
  if (err instanceof InputCatalogError) return err;
  if (err instanceof CommandTimeoutError) return new InputCatalogError('timeout', `${harness} did not answer within ${INPUT_CATALOG_TIMEOUT_MS}ms`);
  if (err instanceof CommandOutputLimitError) return new InputCatalogError('output_limit', `${harness} wrote more than ${INPUT_CATALOG_MAX_OUTPUT_BYTES} bytes`);
  if (err instanceof CommandSpawnError) return new InputCatalogError('spawn_failed', `${harness} could not be started (${err.code})`);
  if (err instanceof AgentRunOutdatedError || err instanceof AgentHostOutdatedError) return new InputCatalogError('agent_outdated', err.message);
  if (err instanceof AgentUnreachableError) return new InputCatalogError('unreachable', err.message);
  return new InputCatalogError('failed', `${harness} input catalog failed`);
}

export type RawInputCandidate = {
  trigger: InputTrigger;
  kind: InputCandidateKind;
  name: string;
  description?: string | null;
  argumentHint?: string | null;
  aliases?: ReadonlyArray<string | null | undefined> | null;
  source?: string | null;
  builtin?: boolean | null;
  options?: ReadonlyArray<{ value: string; label: string; description?: string | null; insert?: string | null }> | null;
};

const CONTROL_CHARS = /[\u0000-\u001f\u007f-\u009f]/g;

export function cleanInputText(value: string): string {
  return value.replace(CONTROL_CHARS, '').trim();
}

function clampText(value: string, max: number): string {
  if (value.length <= max) return value;
  return Array.from(value).slice(0, max).join('');
}

function inputInsert(trigger: InputTrigger, kind: InputCandidateKind, name: string): string {
  return kind === 'agent' ? `@agent-${name} ` : `${trigger}${name} `;
}

/** `builtin` wins; `user` / `project` are kept; a plugin command is named `plugin:command`; anything else (`synced`, `workflow`, ...) is left out. */
export function inputCandidateSource(name: string, builtin: boolean | null | undefined, source: string | null | undefined): InputCandidateSource | undefined {
  if (builtin === true) return 'builtin';
  if (source === 'user' || source === 'project') return source;
  if (name.includes(':')) return 'plugin';
  return undefined;
}

function normalizeOptions(raw: RawInputCandidate['options'], name: string): InputCandidateOption[] {
  if (!raw) return [];
  const options: InputCandidateOption[] = [];
  for (const item of raw) {
    if (options.length >= MAX_INPUT_OPTIONS) break;
    const value = clampText(cleanInputText(item.value), MAX_INPUT_NAME_LENGTH);
    const label = clampText(cleanInputText(item.label), MAX_INPUT_NAME_LENGTH);
    if (value === '' || label === '') continue;
    const insert = item.insert ?? `/${name} ${value}`;
    // The text that is sent is kept as written (newlines included); an option too long to send is left out whole.
    if (insert === '' || insert.length > MAX_INPUT_OPTION_INSERT_LENGTH) continue;
    const description = clampText(cleanInputText(item.description ?? ''), MAX_INPUT_DESCRIPTION_LENGTH);
    options.push({ value, label, ...(description ? { description } : {}), insert });
  }
  return options;
}

export function normalizeInputCandidate(raw: RawInputCandidate): InputCandidate | null {
  const name = clampText(cleanInputText(raw.name), MAX_INPUT_NAME_LENGTH);
  if (name === '' || name.startsWith('__')) return null;
  const description = clampText(cleanInputText(raw.description ?? ''), MAX_INPUT_DESCRIPTION_LENGTH);
  const argumentHint = clampText(cleanInputText(raw.argumentHint ?? ''), MAX_INPUT_ARGUMENT_HINT_LENGTH);
  const aliases: string[] = [];
  const seenAliases = new Set<string>();
  for (const alias of raw.aliases ?? []) {
    if (aliases.length >= MAX_INPUT_ALIASES) break;
    if (typeof alias !== 'string') continue;
    const clean = clampText(cleanInputText(alias), MAX_INPUT_NAME_LENGTH);
    if (clean === '' || clean.startsWith('__') || seenAliases.has(clean)) continue;
    seenAliases.add(clean);
    aliases.push(clean);
  }
  const source = inputCandidateSource(name, raw.builtin, raw.source);
  const options = normalizeOptions(raw.options, name);
  return {
    trigger: raw.trigger,
    kind: raw.kind,
    name,
    insert: inputInsert(raw.trigger, raw.kind, name),
    ...(description ? { description } : {}),
    ...(argumentHint ? { argumentHint } : {}),
    ...(aliases.length > 0 ? { aliases } : {}),
    ...(source ? { source } : {}),
    ...(options.length > 0 ? { options } : {}),
  };
}

export function normalizeInputCandidates(raw: readonly RawInputCandidate[], max: number = MAX_INPUT_CANDIDATES): InputCandidate[] {
  const candidates: InputCandidate[] = [];
  const seen = new Set<string>();
  for (const entry of raw) {
    const candidate = normalizeInputCandidate(entry);
    if (!candidate) continue;
    const key = `${candidate.trigger}\u0000${candidate.name}`;
    if (seen.has(key)) continue;
    seen.add(key);
    candidates.push(candidate);
    if (candidates.length >= max) break;
  }
  return candidates;
}

/** Parses each external entry on its own: a malformed one is skipped, the rest are kept. Unknown fields are stripped. */
export function parseCatalogEntries<T>(entries: readonly unknown[], schema: z.ZodType<T>): T[] {
  const parsed: T[] = [];
  for (const entry of entries) {
    const result = schema.safeParse(entry);
    if (result.success) parsed.push(result.data);
  }
  return parsed;
}

/**
 * Overlays the definition-file commands onto the harness candidates. A matching `/` candidate gets the definition's
 * description and options; a definition with no match is added as a `/` command when the user defined it, or when the
 * harness has no `/` list of its own (`appendCommands`, Codex). Claude's own list only takes the overrides of the shipped ones.
 */
export function applyInputCatalogOverlay(
  candidates: readonly InputCandidate[],
  overlays: readonly InputCatalogOverlay[],
  appendCommands: boolean,
): InputCandidate[] {
  const result = candidates.map((candidate) => ({ ...candidate }));
  // First, so that the few the user made are seen among the harness's hundred.
  const userDefined: InputCandidate[] = [];
  for (const overlay of overlays) {
    const name = clampText(cleanInputText(overlay.name), MAX_INPUT_NAME_LENGTH);
    if (name === '' || name.startsWith('__')) continue;
    const description = clampText(cleanInputText(overlay.description ?? ''), MAX_INPUT_DESCRIPTION_LENGTH);
    const options = normalizeOptions(overlay.options, name);
    const index = result.findIndex((candidate) => candidate.trigger === '/' && candidate.name === name);
    if (index >= 0) {
      result[index] = {
        ...result[index],
        ...(description ? { description } : {}),
        ...(options.length > 0 ? { options } : {}),
      };
    } else if (appendCommands || overlay.userDefined) {
      (overlay.userDefined ? userDefined : result).push({
        trigger: '/',
        kind: 'command',
        name,
        insert: inputInsert('/', 'command', name),
        ...(description ? { description } : {}),
        ...(options.length > 0 ? { options } : {}),
      });
    }
  }
  return [...userDefined, ...result].slice(0, MAX_INPUT_CANDIDATES);
}

/** The candidates the command definitions alone give (when the harness cannot be read). */
export function buildInputDefinitions(overlays: readonly InputCatalogOverlay[]): InputCandidate[] {
  return applyInputCatalogOverlay([], overlays, true);
}

export function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

// ─── External response shapes (Zod strips every field not named here: account data is never kept) ───

export const claudeCommandEntrySchema = z.object({
  name: z.string(),
  description: z.string().nullish(),
  argumentHint: z.string().nullish(),
  aliases: z.array(z.string()).nullish(),
  builtin: z.boolean().nullish(),
  source: z.string().nullish(),
});
export type ClaudeCommandEntry = z.infer<typeof claudeCommandEntrySchema>;

export const claudeAgentEntrySchema = z.object({
  name: z.string(),
  description: z.string().nullish(),
});
export type ClaudeAgentEntry = z.infer<typeof claudeAgentEntrySchema>;

export const claudeInitializeResultSchema = z.object({
  commands: z.array(z.unknown()),
  agents: z.array(z.unknown()).optional(),
  terminal_slash_commands: z.array(z.string()).optional(),
});
export type ClaudeInitializeResult = z.infer<typeof claudeInitializeResultSchema>;

export const codexSkillEntrySchema = z.object({
  name: z.string(),
  description: z.string().nullish(),
  enabled: z.boolean().nullish(),
});
export type CodexSkillEntry = z.infer<typeof codexSkillEntrySchema>;

export const codexSkillsListEntrySchema = z.object({
  cwd: z.string(),
  skills: z.array(z.unknown()),
});

export const codexSkillsListResultSchema = z.object({
  data: z.array(codexSkillsListEntrySchema),
});
export type CodexSkillsListResult = z.infer<typeof codexSkillsListResultSchema>;
