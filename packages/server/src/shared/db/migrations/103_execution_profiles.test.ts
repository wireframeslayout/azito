import fs from 'fs';
import os from 'os';
import path from 'path';
import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { initSecretBox } from '../../crypto/SecretBox';
import { createSecretFileGuard } from '../../os/secretFileGuard';
import { applyMigrations } from '../Database';
import { rehearseGeneration } from '../generation/rehearsal';
import { seedHardCases } from '../testing/hardCaseFixtures';

interface UnitInput {
  id: number;
  name: string;
  workerType?: string | null;
  workerModel?: string | null;
  extraArgs?: string | null;
  review?: string | null;
  implement?: string | null;
}

interface ProfileRow {
  id: number;
  name: string;
  label: string;
  harness: string;
  model: string | null;
  effort: string | null;
  permission_mode: string;
  extra_args: string;
  source_unit_id: number | null;
  rev: number;
  created_at: string;
  updated_at: string;
}

let db: Database.Database;

beforeEach(() => {
  db = new Database(':memory:');
  db.pragma('foreign_keys = ON');
  applyMigrations(db, {}, 90);
});

afterEach(() => db.close());

function addUnit(input: UnitInput): void {
  db.prepare(
    `INSERT INTO units (id, name, worker_type, worker_model, worker_extra_args, review_subagent, implement_subagent)
     VALUES (?, ?, ?, ?, ?, ?, ?)`,
  ).run(input.id, input.name, input.workerType ?? null, input.workerModel ?? null, input.extraArgs ?? null, input.review ?? null, input.implement ?? null);
}

function migrate(): { logs: string } {
  const spy = vi.spyOn(console, 'log').mockImplementation(() => undefined);
  try {
    applyMigrations(db, {});
    const logs = spy.mock.calls.map((call) => String(call[0])).join('\n');
    return { logs };
  } finally {
    spy.mockRestore();
  }
}

const profiles = (): ProfileRow[] => db.prepare('SELECT * FROM execution_profiles ORDER BY id').all() as ProfileRow[];
const argsOf = (p: ProfileRow): string[] => JSON.parse(p.extra_args) as string[];

const enabledSubagent = (provider: string, model: string): string => JSON.stringify({ enabled: true, provider, model });

describe('migration 103: execution profiles', () => {
  it('creates a profile for each claude/codex unit and copies its launch settings', () => {
    addUnit({ id: 1, name: 'My_Claude  Unit!!', workerType: 'claude', workerModel: '  model-x  ', extraArgs: "--settings /path/file.json 'two words'" });
    addUnit({ id: 2, name: 'Codex Unit', workerType: 'codex', workerModel: '   ' });
    addUnit({ id: 3, name: 'No Model', workerType: 'claude', workerModel: null, extraArgs: '' });
    migrate();

    expect(profiles()).toMatchObject([
      {
        name: 'my-claude-unit', label: 'My_Claude  Unit!!', harness: 'claude', model: 'model-x', effort: null,
        permission_mode: 'bypassPermissions', source_unit_id: 1, rev: 1,
      },
      { name: 'codex-unit', label: 'Codex Unit', harness: 'codex', model: null, effort: null, permission_mode: 'bypassPermissions', source_unit_id: 2, rev: 1 },
      { name: 'no-model', label: 'No Model', harness: 'claude', model: null, effort: null, permission_mode: 'bypassPermissions', source_unit_id: 3, rev: 1 },
    ]);
    expect(argsOf(profiles()[0])).toEqual(['--settings', '/path/file.json', 'two words']);
    expect(profiles().every((p) => p.created_at !== '' && p.updated_at !== '')).toBe(true);
  });

  it('leaves every unit row exactly as it was', () => {
    addUnit({ id: 1, name: 'Alpha', workerType: 'claude', workerModel: 'm', extraArgs: '--x 1', review: enabledSubagent('codex', 'o') });
    addUnit({ id: 2, name: '日本語', workerType: 'generic', extraArgs: '"broken' });
    addUnit({ id: 3, name: 'Beta', workerType: 'codex', implement: '{broken' });
    const before = db.prepare('SELECT * FROM units ORDER BY id').all();
    migrate();
    expect(db.prepare('SELECT * FROM units ORDER BY id').all()).toEqual(before);
  });

  it('makes names from Japanese-only, empty and over-long unit names fall back to unit-<id>', () => {
    addUnit({ id: 10, name: '日本語だけの名前', workerType: 'claude' });
    addUnit({ id: 11, name: 'a'.repeat(65), workerType: 'claude' });
    addUnit({ id: 12, name: '  !!!  ', workerType: 'codex' });
    migrate();
    expect(profiles().map((p) => p.name)).toEqual(['unit-10', 'unit-11', 'unit-12']);
    expect(profiles().map((p) => p.label)).toEqual(['日本語だけの名前', 'a'.repeat(65), '  !!!  ']);
  });

  it('disambiguates duplicate names with -<id> and keeps labels as the original names', () => {
    addUnit({ id: 20, name: 'Same Name', workerType: 'claude' });
    addUnit({ id: 21, name: 'same name', workerType: 'codex' });
    migrate();
    expect(profiles().map((p) => [p.name, p.label])).toEqual([
      ['same-name', 'Same Name'],
      ['same-name-21', 'same name'],
    ]);
  });

  it('cuts the front when a duplicate name would exceed 64 characters, keeping -<id> and no trailing hyphen', () => {
    addUnit({ id: 30, name: `${'a'.repeat(60)}--bb`, workerType: 'claude' });
    addUnit({ id: 31, name: `${'A'.repeat(60)}--BB`, workerType: 'claude' });
    migrate();
    const second = profiles()[1];
    expect(second.name.length).toBeLessThanOrEqual(64);
    expect(second.name.endsWith('-31')).toBe(true);
    expect(second.name.endsWith('-')).toBe(false);
    expect(second.name).not.toContain('--');
  });

  it('skips units whose worker_type is not claude or codex and logs only the count', () => {
    addUnit({ id: 1, name: 'Generic Unit', workerType: 'generic', extraArgs: '--secret-arg value' });
    addUnit({ id: 2, name: 'No Type', workerType: null });
    addUnit({ id: 3, name: 'Other', workerType: 'other' });
    addUnit({ id: 4, name: 'Claude Unit', workerType: 'claude' });
    const { logs } = migrate();
    expect(profiles().map((p) => p.name)).toEqual(['claude-unit']);
    expect(logs).toContain('skipped 3 unit(s)');
    expect(logs).not.toContain('Generic Unit');
    expect(logs).not.toContain('secret-arg');
  });

  it('copies no extra arguments and marks the label when they cannot be split or stored', () => {
    addUnit({ id: 1, name: 'Double Quote', workerType: 'claude', extraArgs: '--foo "bar baz"' });
    addUnit({ id: 2, name: 'Forbidden', workerType: 'claude', extraArgs: '--model secret-model' });
    addUnit({ id: 3, name: 'Too Many', workerType: 'claude', extraArgs: Array.from({ length: 33 }, (_, i) => `a${i}`).join(' ') });
    addUnit({ id: 4, name: 'Too Long', workerType: 'claude', extraArgs: `--x ${'a'.repeat(1001)}` });
    addUnit({ id: 5, name: 'Newline', workerType: 'claude', extraArgs: "--x 'line1\nline2'" });
    addUnit({ id: 6, name: 'Nul', workerType: 'claude', extraArgs: '--x a\0b' });
    addUnit({ id: 7, name: 'Fine', workerType: 'claude', extraArgs: '--x 1' });
    const { logs } = migrate();

    for (const p of profiles().filter((row) => row.source_unit_id !== 7)) {
      expect(argsOf(p)).toEqual([]);
      expect(p.label.endsWith('（追加の引数は写せませんでした）')).toBe(true);
    }
    expect(argsOf(profiles().find((p) => p.source_unit_id === 7)!)).toEqual(['--x', '1']);
    expect(logs).toMatch(/Could not copy worker_extra_args for 6 unit\(s\)/);
    for (const secret of ['bar baz', 'secret-model', 'line1', 'a'.repeat(50)]) expect(logs).not.toContain(secret);
  });

  it('does not copy newly forbidden options, controlled codex config keys, or unquoted ~ paths', () => {
    addUnit({ id: 1, name: 'Allowed Tools', workerType: 'claude', extraArgs: '--allowed-tools secret-tool' });
    addUnit({ id: 2, name: 'Worktree', workerType: 'claude', extraArgs: '--worktree feature' });
    addUnit({ id: 3, name: 'Yolo', workerType: 'codex', extraArgs: '--yolo secret-value' });
    addUnit({ id: 4, name: 'Config Key', workerType: 'codex', extraArgs: '-c model=secret-value' });
    addUnit({ id: 5, name: 'Config Tree', workerType: 'codex', extraArgs: '--config=mcp_servers.x.command=secret-value' });
    addUnit({ id: 6, name: 'Tilde', workerType: 'claude', extraArgs: '~/secret-path' });
    addUnit({ id: 7, name: 'Tilde User', workerType: 'claude', extraArgs: '--settings ~user/secret-path' });
    addUnit({ id: 8, name: 'Tilde Equals', workerType: 'claude', extraArgs: '--settings=~/secret-path' });
    addUnit({ id: 9, name: 'Review Word', workerType: 'codex', extraArgs: 'review' });
    addUnit({ id: 10, name: 'Quoted Tilde', workerType: 'claude', extraArgs: "--settings '~/quoted-path'" });
    addUnit({ id: 11, name: 'Plain', workerType: 'claude', extraArgs: '--x 1' });
    const { logs } = migrate();
    const byUnit = new Map(profiles().map((p) => [p.source_unit_id, p]));
    for (let id = 1; id <= 9; id++) {
      const row = byUnit.get(id)!;
      expect(argsOf(row), `unit ${id}`).toEqual([]);
      expect(row.label.endsWith('（追加の引数は写せませんでした）'), `unit ${id}`).toBe(true);
    }
    expect(argsOf(byUnit.get(10)!)).toEqual(['--settings', '~/quoted-path']);
    expect(byUnit.get(10)!.label).toBe('Quoted Tilde');
    expect(argsOf(byUnit.get(11)!)).toEqual(['--x', '1']);
    expect(logs).toMatch(/Could not copy worker_extra_args for 9 unit\(s\)/);
    for (const secret of ['secret-tool', 'secret-value', 'secret-path', 'quoted-path']) expect(logs).not.toContain(secret);
  });

  it('judges codex -c/--config keys in every form and lets other settings through', () => {
    const rejected = [
      '-c model=secret-value',
      '-cmodel=secret-value',
      '-c=model=secret-value',
      '-c model_provider=secret-value',
      '-c model_reasoning_effort=secret-value',
      '-c sandbox_mode=secret-value',
      '--config approval_policy=secret-value',
      '--config=sandbox_workspace_write.network_access=secret-value',
      '-c mcp_servers=secret-value',
      '-c sandbox_workspace_write=secret-value',
    ];
    rejected.forEach((extraArgs, index) => {
      addUnit({ id: index + 1, name: `Rejected ${index + 1}`, workerType: 'codex', extraArgs });
    });
    addUnit({ id: 20, name: 'Allowed Config', workerType: 'codex', extraArgs: '-c foo=bar --profile work' });
    addUnit({ id: 21, name: 'Allowed Review Model', workerType: 'codex', extraArgs: '--config=review_model=fast' });
    addUnit({ id: 22, name: 'Allowed Prefix', workerType: 'codex', extraArgs: '-c mcp_servers_extra=value' });
    addUnit({ id: 23, name: 'Allowed Short Profile', workerType: 'codex', extraArgs: '-p work' });
    const { logs } = migrate();
    const byUnit = new Map(profiles().map((p) => [p.source_unit_id, p]));
    for (let id = 1; id <= rejected.length; id++) {
      const row = byUnit.get(id)!;
      expect(argsOf(row), `unit ${id}`).toEqual([]);
      expect(row.label.endsWith('（追加の引数は写せませんでした）'), `unit ${id}`).toBe(true);
    }
    expect(argsOf(byUnit.get(20)!)).toEqual(['-c', 'foo=bar', '--profile', 'work']);
    expect(argsOf(byUnit.get(21)!)).toEqual(['--config=review_model=fast']);
    expect(argsOf(byUnit.get(22)!)).toEqual(['-c', 'mcp_servers_extra=value']);
    expect(argsOf(byUnit.get(23)!)).toEqual(['-p', 'work']);
    expect(logs).toMatch(new RegExp(`Could not copy worker_extra_args for ${rejected.length} unit\\(s\\)`));
    expect(logs).not.toContain('secret-value');
  });

  it('creates review and implement profiles from enabled subagents with different harness or model', () => {
    addUnit({
      id: 1, name: 'Main', workerType: 'claude', workerModel: 'claude-model',
      review: enabledSubagent('codex', '  codex-review  '),
      implement: enabledSubagent('claude', 'other-model'),
    });
    migrate();
    const rows = profiles();
    expect(rows.map((p) => p.name)).toEqual(['main', 'main-review', 'main-implement']);
    expect(rows[1]).toMatchObject({
      label: 'Main（見直し）', harness: 'codex', model: 'codex-review', effort: null,
      permission_mode: 'bypassPermissions', extra_args: '[]', source_unit_id: 1, rev: 1,
    });
    expect(rows[2]).toMatchObject({ label: 'Main（実装）', harness: 'claude', model: 'other-model', extra_args: '[]' });
  });

  it('skips subagents that are disabled, unsupported, or the same harness and model as the unit', () => {
    addUnit({
      id: 1, name: 'Main', workerType: 'claude', workerModel: 'same-model',
      review: enabledSubagent('claude', '  same-model  '),
      implement: JSON.stringify({ enabled: false, provider: 'codex', model: 'x' }),
    });
    addUnit({
      id: 2, name: 'Generic Provider', workerType: 'claude', workerModel: null,
      review: enabledSubagent('other', 'x'),
      implement: enabledSubagent('claude', ''),
    });
    migrate();
    const rows = profiles();
    expect(rows.filter((p) => p.source_unit_id === 1).map((p) => p.name)).toEqual(['main']);
    expect(rows.filter((p) => p.source_unit_id === 2).map((p) => p.name)).toEqual(['generic-provider']);
  });

  it('keeps the trailing -review/-implement and cuts the front when the subagent name is too long', () => {
    addUnit({
      id: 1, name: 'a'.repeat(60), workerType: 'claude', workerModel: 'm',
      review: enabledSubagent('codex', 'r'), implement: enabledSubagent('codex', 'i'),
    });
    migrate();
    const [body, review, implement] = profiles();
    expect(body.name).toBe('a'.repeat(60));
    expect(review.name.length).toBeLessThanOrEqual(64);
    expect(review.name.endsWith('-review')).toBe(true);
    expect(review.name.endsWith('-')).toBe(false);
    expect(review.name).not.toContain('--');
    expect(implement.name.length).toBeLessThanOrEqual(64);
    expect(implement.name.endsWith('-implement')).toBe(true);
    expect(implement.name.endsWith('-')).toBe(false);
    expect(implement.name).not.toContain('--');
  });

  it('treats broken subagent JSON as disabled, continues, and logs only unit ids and counts without contents', () => {
    addUnit({ id: 1, name: 'Broken', workerType: 'claude', review: '{"enabled":true,"provider":"claude","secret-key":"top-secret"', implement: '{"enabled":true,"provider":"claude"}' });
    addUnit({ id: 2, name: 'Good', workerType: 'claude', review: enabledSubagent('codex', 'ok'), implement: '{also-broken' });
    addUnit({ id: 3, name: 'Weird', workerType: 'claude', review: '{"enabled":"yes","provider":"codex","model":"m"}' });
    const { logs } = migrate();
    expect(profiles().map((p) => p.name)).toEqual(['broken', 'good', 'good-review', 'weird']);
    expect(logs).toContain('4 broken subagent configuration(s)');
    expect(logs).toContain('1, 2, 3');
    expect(logs).not.toContain('top-secret');
    expect(logs).not.toContain('secret-key');
    expect(logs).not.toContain('also-broken');
  });
});

describe('migration 103 on a generation 1 database', () => {
  it('passes the generation preparation and creates execution_profiles', async () => {
    const dir = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-m103-'));
    const guard = createSecretFileGuard(process.platform, process.env);
    try {
      initSecretBox(path.join(dir, 'master.key'), guard);
      const source = path.join(dir, 'data.db');
      const seeded = new Database(source);
      seedHardCases(seeded);
      seeded.prepare("INSERT INTO units (id, name, worker_type, worker_model) VALUES (100, 'Generation One', 'claude', 'model-a')").run();
      seeded.close();

      const report = await rehearseGeneration({ source, workDir: path.join(dir, 'work'), secretFileGuard: guard });
      expect(report.failure).toBeNull();
      expect(report.passed).toBe(true);
      expect(report.rows.find((row) => row.table === 'execution_profiles')).toMatchObject({ before: null, after: 1 });
    } finally {
      fs.rmSync(dir, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
    }
  });
});
