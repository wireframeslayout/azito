import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../../../../shared/db/Database';
import type { TreeChanges } from '../../../git/readTreeState';
import { SqliteRunRepository } from '../../../runs/SqliteRunRepository';
import type { RunRef } from '../../../runs/Run';
import { ReadOnlyGuard } from './ReadOnlyGuard';
import type { StepSessionRow } from './SqliteStepSessionRepository';

let db: Database.Database;
let run: RunRef;
let warnings: string[];
let changes: () => Promise<TreeChanges | null>;
let read: number;
/** The message of the row that ends; null: nothing was handed to a conversation. */
let commandId: string | null;
let guard: ReadOnlyGuard;

beforeEach(() => {
  db = new Database(':memory:');
  applyMigrations(db, {});
  db.prepare("INSERT INTO projects (name) VALUES ('p')").run();
  db.prepare("INSERT INTO tasks (project_id, title) VALUES (1, 't')").run();
  run = new SqliteRunRepository(db).current(1);
  db.prepare("UPDATE runs SET engine = 'steps' WHERE id = ?").run(run.runId);
  warnings = [];
  read = 0;
  commandId = 'c1';
  changes = async () => null;
  guard = new ReadOnlyGuard({
    db,
    rows: { get: () => ({ commandId }) as StepSessionRow },
    git: {
      getTreeState: async () => ({ head: null, branch: 'main', files: { [`${++read}`]: 'x' } }),
      getTreeChanges: () => changes(),
    },
    serverRepo: { findByName: () => ({ name: 'local' }) as never },
    warn: (message) => warnings.push(message),
  });
});

afterEach(() => db.close());

const stored = (): string | null => (db.prepare('SELECT read_only_baseline AS b FROM runs WHERE id = ?').get(run.runId) as { b: string | null }).b;

describe('ReadOnlyGuard', () => {
  it('takes the worktree once for partners that ask together', async () => {
    await Promise.all([guard.capture(run, 'local', '/w'), guard.capture(run, 'local', '/w')]);
    expect(read).toBe(1);
    expect(JSON.parse(stored()!)).toMatchObject({ serverName: 'local', cwd: '/w', state: { files: { 1: 'x' } }, flagged: [] });
  });

  it('says nothing when nothing changed', async () => {
    await guard.capture(run, 'local', '/w');
    expect(await guard.compare(run, 1, new AbortController().signal)).toBeNull();
    expect(warnings).toEqual([]);
  });

  it('names the files, ten at most, and logs only how many', async () => {
    await guard.capture(run, 'local', '/w');
    const files = Array.from({ length: 12 }, (_, i) => `f${i}.ts`);
    changes = async () => ({ files, branch: null, head: null });
    expect(await guard.compare(run, 1, new AbortController().signal)).toBe(
      `書かないステップがファイルを変えた: ${files.slice(0, 10).map((file) => `\`${file}\``).join(', ')} ほか 2 件。人が同じ作業ツリーを触ったときも、ここに出ます。`,
    );
    expect(warnings).toEqual([`[steps] run ${run.runId}: the worktree changed during a read-only step (12 files)`]);
  });

  it('writes out what would break a line or turn a name around', async () => {
    await guard.capture(run, 'local', '/w');
    changes = async () => ({ files: ['a\nb\u202etxt'], branch: { from: 'main', to: null }, head: { from: 'a'.repeat(40), to: 'b'.repeat(40) } });
    expect(await guard.compare(run, 1, new AbortController().signal)).toBe(
      '書かないステップがファイルを変えた: `a<U+000A>b<U+202E>txt`。ブランチが `main` から なし に変わりました。'
      + 'コミットが aaaaaaa から bbbbbbb に変わりました。人が同じ作業ツリーを触ったときも、ここに出ます。',
    );
  });

  it('says why it could not compare, and refuses to start what it could not take', async () => {
    await guard.capture(run, 'local', '/w');
    changes = async () => { throw new Error('git status failed'); };
    expect(await guard.compare(run, 1, new AbortController().signal)).toBe('書かないステップの前後を比べられなかった: `git status failed`');

    const broken = new ReadOnlyGuard({
      db,
      rows: { get: () => null },
      git: { getTreeState: async () => { throw new Error('no git'); }, getTreeChanges: async () => null },
      serverRepo: { findByName: () => ({ name: 'local' }) as never },
      warn: () => undefined,
    });
    db.prepare('UPDATE runs SET read_only_baseline = NULL').run();
    await expect(broken.capture(run, 'local', '/w')).rejects.toThrow('書かないステップの前後を比べられなかった: `no git`');
  });

  it('with nothing taken, stops a row that was handed over and no other', async () => {
    expect(await guard.compare(run, 1, new AbortController().signal)).toContain('始める前の状態がありません');
    commandId = null;
    expect(await guard.compare(run, 1, new AbortController().signal)).toBeNull();
  });
});
