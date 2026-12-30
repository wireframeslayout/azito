import type Database from 'better-sqlite3';

export const version = 103;
export const description = 'Execution profiles: named AI launch settings, copied from Units';

type Harness = 'claude' | 'codex';

interface UnitRow {
  id: number;
  name: string;
  worker_type: string | null;
  worker_model: string | null;
  worker_extra_args: string | null;
  review_subagent: string | null;
  implement_subagent: string | null;
}

interface ForbiddenList {
  longs: readonly string[];
  shorts: readonly string[];
  words: readonly string[];
}

const FORBIDDEN: Record<Harness, ForbiddenList> = {
  claude: {
    longs: [
      '--print',
      '--input-format',
      '--output-format',
      '--resume',
      '--continue',
      '--session-id',
      '--fork-session',
      '--resume-session-at',
      '--permission-prompt-tool',
      '--permission-mode',
      '--dangerously-skip-permissions',
      '--allowedTools',
      '--allowed-tools',
      '--disallowedTools',
      '--disallowed-tools',
      '--tools',
      '--allow-dangerously-skip-permissions',
      '--permission-prompts',
      '--mcp-config',
      '--strict-mcp-config',
      '--bg',
      '--background',
      '--cloud',
      '--desktop',
      '--teleport',
      '--remote-control',
      '--from-pr',
      '--tmux',
      '--worktree',
      '--no-session-persistence',
      '--replay-user-messages',
      '--json-schema',
      '--help',
      '--version',
      '--model',
      '--effort',
      '--verbose',
      '--include-partial-messages',
    ],
    shorts: ['-p', '-r', '-c', '-w', '-h', '-v'],
    words: [],
  },
  codex: {
    longs: [
      '--json',
      '--model',
      '--sandbox',
      '--dangerously-bypass-approvals-and-sandbox',
      '--yolo',
      '--ask-for-approval',
      '--approve-for-me',
      '--worktree',
      '--remote',
      '--cd',
      '--output-last-message',
      '--help',
      '--version',
    ],
    shorts: ['-m', '-s', '-C', '-o', '-a', '-h', '-V'],
    words: ['resume', 'exec', 'e', 'review', 'fork', 'cloud', 'mcp', 'login', 'logout', 'apply'],
  },
};

const CODEX_CONFIG_EXACT = new Set(['model', 'model_provider', 'model_reasoning_effort', 'sandbox_mode', 'approval_policy']);
const CODEX_CONFIG_TREES = ['mcp_servers', 'sandbox_workspace_write'];

const SHELL_SYNTAX = /["`$&|;<>()%^!\r\n]/;
const EXTRA_ARGS_SUFFIX = '（追加の引数は写せませんでした）';
const REVIEW_LABEL_SUFFIX = '（見直し）';
const IMPLEMENT_LABEL_SUFFIX = '（実装）';
const MAX_ARGS = 32;
const MAX_ARG_LENGTH = 1000;

function isHarness(value: string | null): value is Harness {
  return value === 'claude' || value === 'codex';
}

function normalizeModel(value: string | null): string | null {
  if (value === null) return null;
  const trimmed = value.trim();
  return trimmed === '' ? null : trimmed;
}

/** Split like WorkerLaunch.splitCommandLine (plain words and single-quoted words only); kept here so old rows always migrate the same way. */
function splitCommandLine(line: string): string[] {
  const words: string[] = [];
  let current: string | null = null;
  let atWordStart = true;
  let afterLongEquals = false;
  let i = 0;
  while (i < line.length) {
    const ch = line[i];
    if (ch === ' ' || ch === '\t') {
      if (current !== null) words.push(current);
      current = null;
      atWordStart = true;
      afterLongEquals = false;
      i++;
      continue;
    }
    current ??= '';
    if (ch === "'") {
      const close = line.indexOf("'", i + 1);
      if (close < 0) throw new Error('unterminated single quote');
      current += line.slice(i + 1, close);
      i = close + 1;
      atWordStart = false;
      afterLongEquals = false;
      continue;
    }
    if (ch === '\\' && line[i + 1] === "'") throw new Error('escaped quote');
    if (SHELL_SYNTAX.test(ch)) throw new Error('shell syntax');
    // A word starting with ~ or --name=~ is not copied: the value is not expanded, it is taken as written.
    if (ch === '~' && (atWordStart || afterLongEquals)) throw new Error('tilde');
    const next: string = current + ch;
    afterLongEquals = ch === '=' && /^--[^=]+=$/.test(next);
    atWordStart = false;
    current = next;
    i++;
  }
  if (current !== null) words.push(current);
  if (words.length === 0) throw new Error('empty');
  return words;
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

/** Returns the name of an argument that cannot be stored (never its value). */
function forbiddenArgument(args: readonly string[], index: number, harness: Harness): string | null {
  const arg = args[index]!;
  if (harness === 'codex') {
    const spec = codexConfigSpec(args, index);
    if (spec !== null) {
      const key = forbiddenCodexConfigKey(spec);
      if (key !== null) return key;
    }
  }
  const list = FORBIDDEN[harness];
  for (const name of list.longs) {
    if (arg === name || arg.startsWith(`${name}=`)) return name;
  }
  for (const name of list.shorts) {
    if (arg === name || (arg.startsWith(name) && arg.length > name.length)) return name;
  }
  for (const word of list.words) {
    if (arg === word) return word;
  }
  return null;
}

function canCopyArgs(args: string[], harness: Harness): boolean {
  if (args.length > MAX_ARGS) return false;
  for (let i = 0; i < args.length; i++) {
    const arg = args[i]!;
    if (arg.length > MAX_ARG_LENGTH || /[\r\n\0]/.test(arg)) return false;
    if (forbiddenArgument(args, i, harness) !== null) return false;
  }
  return true;
}

/** Normalizes a Unit name for a profile; an empty or too-long result falls back to `unit-<id>`. */
function normalizedBase(name: string, id: number): string {
  const normalized = name.toLowerCase().replace(/[^a-z0-9-]+/g, '-').replace(/^-+|-+$/g, '');
  if (normalized === '' || normalized.length > 64) return `unit-${id}`;
  return normalized;
}

/** Fits `base + tail` in 64 characters, cutting the end of base and never leaving a trailing `-` before the tail. */
function fitName(base: string, tail: string): string {
  if (base.length + tail.length <= 64) return base + tail;
  const head = base.slice(0, Math.max(64 - tail.length, 0)).replace(/-+$/, '');
  return (head === '' ? 'unit' : head) + tail;
}

/** Claims a name, appending `desiredTail` and a counter when it is taken. */
function claimName(base: string, desiredTail: string, used: Set<string>): { name: string; tail: string } {
  let tail = desiredTail;
  let candidate = fitName(base, tail);
  if (used.has(candidate)) {
    for (let n = 2; ; n++) {
      tail = `-${n}${desiredTail}`;
      candidate = fitName(base, tail);
      if (!used.has(candidate)) break;
    }
  }
  used.add(candidate);
  return { name: candidate, tail };
}

type ParsedSubagent =
  | { kind: 'absent' }
  | { kind: 'disabled' }
  | { kind: 'broken' }
  | { kind: 'enabled'; provider: Harness; model: string | null };

function parseSubagent(raw: string | null): ParsedSubagent {
  if (raw === null || raw.trim() === '' || raw.trim() === 'null') return { kind: 'absent' };
  let parsed: unknown;
  try {
    parsed = JSON.parse(raw);
  } catch {
    return { kind: 'broken' };
  }
  if (parsed === null) return { kind: 'absent' };
  if (typeof parsed !== 'object' || Array.isArray(parsed)) return { kind: 'broken' };
  const obj = parsed as Record<string, unknown>;
  if (typeof obj['enabled'] !== 'boolean') return { kind: 'broken' };
  if (typeof obj['provider'] !== 'string' || typeof obj['model'] !== 'string') return { kind: 'broken' };
  if (!obj['enabled']) return { kind: 'disabled' };
  if (!isHarness(obj['provider'])) return { kind: 'disabled' };
  return { kind: 'enabled', provider: obj['provider'], model: normalizeModel(obj['model']) };
}

function copyExtraArgs(raw: string | null, harness: Harness): { args: string[]; copied: boolean } {
  if (raw === null || raw.trim() === '') return { args: [], copied: true };
  try {
    const args = splitCommandLine(raw);
    if (!canCopyArgs(args, harness)) return { args: [], copied: false };
    return { args, copied: true };
  } catch {
    return { args: [], copied: false };
  }
}

export function up(db: Database.Database): void {
  db.exec(`
    CREATE TABLE execution_profiles (
      id INTEGER PRIMARY KEY AUTOINCREMENT,
      name TEXT NOT NULL UNIQUE,
      label TEXT NOT NULL,
      harness TEXT NOT NULL,
      model TEXT,
      effort TEXT,
      permission_mode TEXT NOT NULL,
      extra_args TEXT NOT NULL,
      source_unit_id INTEGER,
      rev INTEGER NOT NULL DEFAULT 1,
      created_at TEXT NOT NULL DEFAULT (datetime('now')),
      updated_at TEXT NOT NULL DEFAULT (datetime('now'))
    )
  `);

  const units = db
    .prepare('SELECT id, name, worker_type, worker_model, worker_extra_args, review_subagent, implement_subagent FROM units ORDER BY id')
    .all() as UnitRow[];
  const insert = db.prepare(
    `INSERT INTO execution_profiles (name, label, harness, model, effort, permission_mode, extra_args, source_unit_id, rev)
     VALUES (?, ?, ?, ?, NULL, 'bypassPermissions', ?, ?, 1)`,
  );
  const used = new Set<string>();
  let skipped = 0;
  let created = 0;
  const uncopyableIds: number[] = [];
  const brokenSubagentIds: number[] = [];
  let brokenSubagentCount = 0;

  for (const unit of units) {
    if (!isHarness(unit.worker_type)) {
      skipped++;
      continue;
    }
    const harness = unit.worker_type;
    const unitModel = normalizeModel(unit.worker_model);
    const copied = copyExtraArgs(unit.worker_extra_args, harness);
    let label = unit.name;
    if (!copied.copied) {
      label += EXTRA_ARGS_SUFFIX;
      uncopyableIds.push(unit.id);
    }
    const base = normalizedBase(unit.name, unit.id);
    const bodyTail = used.has(base) ? `-${unit.id}` : '';
    const body = claimName(base, bodyTail, used);
    insert.run(body.name, label, harness, unitModel, JSON.stringify(copied.args), unit.id);
    created++;

    const subagents: Array<{ raw: string | null; suffix: string; labelSuffix: string }> = [
      { raw: unit.review_subagent, suffix: '-review', labelSuffix: REVIEW_LABEL_SUFFIX },
      { raw: unit.implement_subagent, suffix: '-implement', labelSuffix: IMPLEMENT_LABEL_SUFFIX },
    ];
    for (const subagent of subagents) {
      const parsed = parseSubagent(subagent.raw);
      if (parsed.kind === 'broken') {
        brokenSubagentCount++;
        brokenSubagentIds.push(unit.id);
        continue;
      }
      if (parsed.kind !== 'enabled') continue;
      if (parsed.provider === harness && parsed.model === unitModel) continue;
      const claimed = claimName(base, `${body.tail}${subagent.suffix}`, used);
      insert.run(claimed.name, `${unit.name}${subagent.labelSuffix}`, parsed.provider, parsed.model, '[]', unit.id);
      created++;
    }
  }

  console.log(`[migration 103] Created ${created} execution profile(s); skipped ${skipped} unit(s) whose worker_type is not claude or codex`);
  if (uncopyableIds.length > 0) {
    console.log(`[migration 103] Could not copy worker_extra_args for ${uncopyableIds.length} unit(s): ${uncopyableIds.join(', ')}`);
  }
  if (brokenSubagentCount > 0) {
    const uniqueIds = [...new Set(brokenSubagentIds)];
    console.log(`[migration 103] Ignored ${brokenSubagentCount} broken subagent configuration(s) on ${uniqueIds.length} unit(s): ${uniqueIds.join(', ')}`);
  }
}
