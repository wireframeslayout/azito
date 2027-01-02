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
      getTrackedSince: async () => new Set<string>(),
      getHeadMark: async () => null,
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

  it('names the files and what else moved, and logs only how many', async () => {
    await guard.capture(run, 'local', '/w');
    const files = Array.from({ length: 12 }, (_, i) => `f${i}.ts`);
    changes = async () => ({ files, untrackedFiles: ['f11.ts'], branch: { from: 'main', to: null }, head: { from: 'a'.repeat(40), to: 'b'.repeat(40) } });
    expect(await guard.compare(run, 1, new AbortController().signal)).toEqual({
      reason: 'read_only_changed',
      files: { changed: { total: 12, names: ['f11.ts', ...files.slice(0, 11)], branch: { from: 'main', to: null }, head: { from: 'aaaaaaa', to: 'bbbbbbb' }, newFiles: 1, remembered: true, since: null } },
      untracked: ['f11.ts'],
    });
    expect(warnings).toEqual([`[steps] run ${run.runId}: the worktree changed during a read-only step (12 files)`]);
  });

  it('remembers only the new files the list holds where there are more than it holds', async () => {
    await guard.capture(run, 'local', '/w');
    const files = Array.from({ length: 2001 }, (_, i) => `f${i}.ts`);
    changes = async () => ({ files, untrackedFiles: files, branch: null, head: null });
    const report = await guard.compare(run, 1, new AbortController().signal);
    expect(report).toMatchObject({ files: { changed: { total: 2001, newFiles: 2001, remembered: false } } });
    expect(report!.files.changed!.names).toHaveLength(2000);
    expect(report!.untracked).toHaveLength(2000);
  });

  it('lists the new files first, so that none is approved without its name having been shown', async () => {
    await guard.capture(run, 'local', '/w');
    const tracked = Array.from({ length: 2000 }, (_, i) => `a${String(i).padStart(4, '0')}.ts`);
    changes = async () => ({ files: [...tracked, 'zzz.log'], untrackedFiles: ['zzz.log'], branch: null, head: null });
    const report = await guard.compare(run, 1, new AbortController().signal);
    expect(report!.files.changed!.names).toHaveLength(2000);
    expect(report!.files.changed!.names[0]).toBe('zzz.log');
    expect(report!.untracked).toEqual(['zzz.log']);
  });

  it('does not remember a new file whose name is shown cut', async () => {
    await guard.capture(run, 'local', '/w');
    const long = 'x'.repeat(300);
    changes = async () => ({ files: ['a.log', long], untrackedFiles: ['a.log', long], branch: null, head: null });
    const report = await guard.compare(run, 1, new AbortController().signal);
    expect(report).toMatchObject({ untracked: ['a.log'], files: { changed: { remembered: false } } });
  });

  it('remembers no name that the list is cut before, however the ones before it are left out', async () => {
    await guard.capture(run, 'local', '/w');
    const long = Array.from({ length: 2000 }, (_, i) => `a${String(i).padStart(4, '0')}${'x'.repeat(300)}`);
    const files = [...long, 'z_source.ts'];
    changes = async () => ({ files, untrackedFiles: files, branch: null, head: null });
    const report = await guard.compare(run, 1, new AbortController().signal);
    expect(report!.files.changed!.names).not.toContain('z_source.ts');
    expect(report!.untracked ?? []).not.toContain('z_source.ts');
  });

  it('cuts a name of any length', async () => {
    await guard.capture(run, 'local', '/w');
    changes = async () => ({ files: ['x'.repeat(4096)], untrackedFiles: [], branch: null, head: null });
    const report = await guard.compare(run, 1, new AbortController().signal);
    expect(report!.files.changed!.names).toEqual([`${'x'.repeat(200)}…`]);
  });

  it('keeps names out of the reason, so that none passes for a sentence of it', async () => {
    await guard.capture(run, 'local', '/w');
    const name = 'a\nb\u202etxt`; stopped_by_user';
    changes = async () => ({ files: [name], untrackedFiles: [], branch: { from: name, to: null }, head: null });
    expect(await guard.compare(run, 1, new AbortController().signal)).toMatchObject({
      reason: 'read_only_changed', files: { changed: { names: [name], branch: { from: name, to: null } } },
    });
  });

  it('marks what an error says as quoted, writing out what would end the mark or split the reason', async () => {
    await guard.capture(run, 'local', '/w');
    changes = async () => { throw new Error('a\u202e`; stopped_by_user'); };
    expect(await guard.compare(run, 1, new AbortController().signal))
      .toMatchObject({ reason: '書かないステップの前後を比べられなかった: `a<U+202E><U+0060><U+003B> stopped_by_user`' });
  });

  it('says why it could not compare, and refuses to start what it could not take', async () => {
    await guard.capture(run, 'local', '/w');
    changes = async () => { throw new Error('git status failed'); };
    expect(await guard.compare(run, 1, new AbortController().signal))
      .toMatchObject({ reason: '書かないステップの前後を比べられなかった: `git status failed`' });

    const broken = new ReadOnlyGuard({
      db,
      rows: { get: () => null },
      git: { getTreeState: async () => { throw new Error('no git'); }, getTreeChanges: async () => null, getTrackedSince: async () => new Set<string>(), getHeadMark: async () => null },
      serverRepo: { findByName: () => ({ name: 'local' }) as never },
      warn: () => undefined,
    });
    db.prepare('UPDATE runs SET read_only_baseline = NULL').run();
    await expect(broken.capture(run, 'local', '/w')).rejects.toThrow('書かないステップの前後を比べられなかった: `no git`');
  });

  it('with nothing taken, stops a row that was handed over and no other', async () => {
    expect((await guard.compare(run, 1, new AbortController().signal))!.reason).toContain('始める前の状態がありません');
    commandId = null;
    expect(await guard.compare(run, 1, new AbortController().signal)).toBeNull();
  });
});
