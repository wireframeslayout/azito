import Database from 'better-sqlite3';
import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { applyMigrations } from '../Database';
import { foreignKeyViolations, GENERATION_CHECKS, takeBaseline } from '../generation/checks';
import { assertLineage } from '../generation/lineage';
import { LINEAGE_RULES } from '../generation/lineageRules';
import { seedHardCases, type HardCases } from '../testing/hardCaseFixtures';
import * as runsMigration from './093_runs';

let db: Database.Database;
let cases: HardCases;

beforeEach(() => {
  db = new Database(':memory:');
  cases = seedHardCases(db);
});

afterEach(() => db.close());

interface RunRow { id: number; task_id: number; status: string; started_at: string | null; ended_at: string | null; migrated: number }
const runsOf = (taskId: number): RunRow[] => db.prepare('SELECT * FROM runs WHERE task_id = ?').all(taskId) as RunRow[];

describe('migration 093: runs', () => {
  it('passes every check of a build on the hard cases', () => {
    const sourceViolations = foreignKeyViolations(db);
    const baseline = takeBaseline(db);
    applyMigrations(db, {});
    for (const check of GENERATION_CHECKS) expect(() => check.run({ copy: db, baseline, sourceViolations, appliedBefore: new Set() }), check.name).not.toThrow();
  });

  it('gives one migrated run to every task with a trace, and none to an untouched one', () => {
    applyMigrations(db, {});
    for (const id of [...Object.values(cases.byStatus), ...Object.values(cases.openWithTrace), cases.runningNow]) {
      expect(runsOf(id), `task ${id}`).toMatchObject([{ migrated: 1 }]);
      expect(runsOf(id)[0].started_at).not.toBeNull();
    }
    expect(runsOf(cases.untouched)).toEqual([]);
    expect(cases.twiceImported.flatMap(runsOf)).toEqual([]);
    expect(runsOf(cases.preApproved)).toMatchObject([{ status: 'open', started_at: null }]);
  });

  it('dates the end of a run only where it is not working', () => {
    applyMigrations(db, {});
    expect(runsOf(cases.byStatus.archived)[0].ended_at).not.toBeNull();
    expect(runsOf(cases.runningNow)[0].ended_at).toBeNull();
    expect(runsOf(cases.byStatus.open)[0].ended_at).toBeNull();
  });

  it('keeps the unit of the time of the migration on the run, not as an approval', () => {
    applyMigrations(db, {});
    const rows = db.prepare('SELECT kind, content, fingerprint FROM run_snapshots WHERE run_id = ?').all(runsOf(cases.byStatus.review)[0].id);
    expect(rows).toMatchObject([{ kind: 'migrated', fingerprint: null }]);
    expect(JSON.parse((rows[0] as { content: string }).content).unitAtMigration.name).toBe('secret-unit');
    expect(() => db.prepare("UPDATE run_snapshots SET content = '{}' WHERE id > 0").run()).toThrow(/never rewritten/);
  });

  it('lets one task have one working run only', () => {
    applyMigrations(db, {});
    const add = (number: number, status: string): unknown => db.prepare('INSERT INTO runs (task_id, number, status) VALUES (?, ?, ?)').run(cases.runningNow, number, status);
    expect(() => add(2, 'waiting_input')).toThrow(/UNIQUE/);
    expect(() => add(2, 'review')).not.toThrow();
  });

  it('never issues a run id again', () => {
    applyMigrations(db, {});
    const last = (db.prepare('SELECT MAX(id) AS id FROM runs').get() as { id: number }).id;
    db.prepare('DELETE FROM runs WHERE id = ?').run(last);
    expect(Number(db.prepare('INSERT INTO runs (task_id, number) VALUES (?, 1)').run(cases.untouched).lastInsertRowid)).toBeGreaterThan(last);
  });

  it('drops the runs with their task and leaves no record pointing at one', () => {
    applyMigrations(db, {});
    const taskId = cases.byStatus.review;
    db.prepare('DELETE FROM tasks WHERE id = ?').run(taskId);
    expect(runsOf(taskId)).toEqual([]);
    expect(db.prepare('SELECT COUNT(*) AS n FROM execution_log WHERE run_id IS NOT NULL AND task_id IS NULL').get()).toEqual({ n: 0 });
  });

  it.each([
    ['a plan filed under another task', "UPDATE runs SET plan_markdown = 'x' WHERE task_id = ?"],
    ['a log line under another run', 'UPDATE execution_log SET run_id = run_id + 1 WHERE task_id = ?'],
    ['a token left without its run', 'UPDATE task_tokens SET run_id = NULL WHERE task_id = ?'],
    ['a run that was not made', 'DELETE FROM runs WHERE task_id = ?'],
  ])('is caught when the migration is one row off: %s', (_what, sql) => {
    applyMigrations(db, {});
    db.prepare(sql).run(cases.byStatus.review);
    expect(() => assertLineage(db, LINEAGE_RULES)).toThrow();
  });

  it('lets a lower number that arrives later still be applied (branches merge out of order)', () => {
    // A database that got 093 before 090 was merged.
    db.transaction(() => {
      runsMigration.up(db);
      db.prepare('INSERT INTO _migrations (version, description) VALUES (93, ?)').run(runsMigration.description);
    })();
    applyMigrations(db, {});
    expect(db.prepare('SELECT version FROM _migrations WHERE version IN (90, 93) ORDER BY version').all()).toEqual([{ version: 90 }, { version: 93 }]);
  });
});
