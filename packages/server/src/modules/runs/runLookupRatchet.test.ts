import { describe, expect, it } from 'vitest';
import * as fs from 'fs';
import * as path from 'path';

/**
 * Ratchet (#787): an operation carries the run it began with. Asking again which run a task is on, after that, is how one
 * run's doings reach another. This test counts every place that asks, per file, and fails when a count differs from the
 * table below. A new place has to say here why asking is right there; a removed one has its number lowered.
 *
 * What it counts, in non-test code, outside comments: `currentRun(` (the newest run), `continueRun(` (the run to go on
 * with), `prepareRun(` / `startRun(` (making one), `currentRunSql(` (the newest run in SQL), and `findRunningByTask(` (a turn
 * by task alone).
 */
const SRC_ROOT = path.resolve(__dirname, '..', '..');
const LOOKUP = /(?<![A-Za-z])(?:currentRun|continueRun|prepareRun|startRun|currentRunSql|findRunningByTask)\(/g;

const ALLOWED: Record<string, [count: number, why: string]> = {
  // Definitions and the queries behind "the newest run".
  'modules/runs/SqliteRunRepository.ts': [1, 'the one place that says what the newest and the last started run are'],
  'modules/tasks/SqliteTaskRepository.ts': [5, 'the task view shows the newest run; the delegating methods'],
  'modules/tasks/Task.ts': [4, 'the interface'],
  'shared/db/currentRun.ts': [1, 'the one place that says it in SQL'],
  // A request from a person about the task as it is shown to them: asked once, at its entry.
  'modules/tasks/routes.ts': [4, 'PUT, retry and the approval screen write what is shown; an answer goes on with the run'],
  'modules/tasks/TaskThreadRunCloser.ts': [2, 'archiving a thread writes the run the task shows, for the status change of a denied approval and for the archive itself'],
  'modules/units/routes.ts': [1, 'a plan approval goes on with the run, asked once'],
  'modules/tasks/execution/ExecutionApprovalDecision.ts': [3, 'a decision is about what is waiting, i.e. shown; asked once per decision'],
  // The start of an operation that goes on with a run.
  'modules/tasks/execution/ExecuteTaskUseCase.ts': [6, 'execute: refusals on the shown run, a successor only for an approval block, the start; a follow-up goes on and is refused while a successor waits'],
  'modules/tasks/execution/ExecutionGate.ts': [2, "an execution's gate has no run yet: it notes on the shown one and blocks a successor; any other is given its run"],
  'modules/tasks/TaskRestoreService.ts': [2, 'a restore reads the run the task shows when called and goes on with the run the task was archived with'],
  'modules/windows/WindowRespawnService.ts': [2, 'a respawn or legacy recovery fixes the run of the worker once, when it begins'],
  'modules/tasks/recovery/RecoverStuckTasksUseCase.ts': [1, 'recovery fixes the run when it begins and carries it to the resume'],
  // Rows made for what is current while the per-task lock is held and the run was checked, or for a person's action.
  'modules/windows/SqliteWindowRepository.ts': [3, 'a window made or adopted now; a rename of the window the task shows'],
  'modules/tasks/tokens/SqliteTaskTokenRepository.ts': [1, 'a token is minted with its window, under the per-task lock'],
  'modules/tasks/execution/TaskWindowDestruction.ts': [2, 'forgets the window name the task shows, only if it matches, under the per-task lock'],
  'modules/tasks/turns/SupervisorProgressBridge.ts': [1, 'a supervisor started by hand names no run'],
  'modules/tasks/turns/SqliteAgentTurnRepository.ts': [1, 'the query of the above'],
};

function sourceFiles(dir: string): string[] {
  return fs.readdirSync(dir, { withFileTypes: true }).flatMap((entry) => {
    const full = path.join(dir, entry.name);
    if (entry.isDirectory()) return entry.name === 'testing' ? [] : sourceFiles(full);
    return /\.ts$/.test(entry.name) && !/\.test\.ts$/.test(entry.name) ? [full] : [];
  });
}

/** The file without its comment lines. */
function codeOf(file: string): string {
  return fs.readFileSync(file, 'utf8').split('\n').filter((line) => !/^\s*(\/\/|\/\*|\*)/.test(line)).join('\n');
}

function countIn(file: string): number {
  return codeOf(file).match(LOOKUP)?.length ?? 0;
}

describe('asking which run a task is on', () => {
  it('happens only where the table says, and each place says why', () => {
    const found = Object.fromEntries(sourceFiles(SRC_ROOT)
      .map((file) => [path.relative(SRC_ROOT, file).split(path.sep).join('/'), countIn(file)] as const)
      .filter(([, count]) => count > 0)
      .sort(([a], [b]) => a.localeCompare(b)));
    const allowed = Object.fromEntries(Object.entries(ALLOWED).map(([file, [count]]) => [file, count]).sort(([a], [b]) => String(a).localeCompare(String(b))));
    expect(found).toEqual(allowed);
  });
});

/**
 * Which run is "the newest" is said in one file (shared/db/currentRun.ts), which leaves the withdrawn ones out. A query on
 * `runs` that picks by MAX or a descending order anywhere else would have its own idea of it, and so would TypeScript that
 * compares run numbers.
 */
const LITERAL = /`(?:[^`\\]|\\.)*`|'(?:[^'\\\n]|\\.)*'|"(?:[^"\\\n]|\\.)*"/g;
const NEWEST_IN_SQL = (literal: string): boolean => /\b(?:FROM|JOIN|UPDATE)\s+runs\b/i.test(literal) && /\bDESC\b|\bMAX\s*\(/i.test(literal);
const NEWEST_IN_TS = /\.number\b[^\n;]*\s[-<>]=?\s[^\n;]*\.number\b|Math\.max\([^\n;]*\.number\b/;

const picksNewestItself = (code: string): boolean => (code.match(LITERAL) ?? []).some(NEWEST_IN_SQL) || NEWEST_IN_TS.test(code);

describe('saying which run is the newest', () => {
  it('is noticed in the forms it could take', () => {
    expect(picksNewestItself("db.prepare('UPDATE runs SET x = 1 WHERE id = (SELECT id FROM runs ORDER BY number DESC LIMIT 1)')")).toBe(true);
    expect(picksNewestItself('db.prepare(`SELECT MAX(id)\n FROM runs WHERE task_id = ?`)')).toBe(true);
    expect(picksNewestItself('runs.sort((a, b) => b.number - a.number)')).toBe(true);
    expect(picksNewestItself("db.prepare('SELECT id FROM runs WHERE id = ?')")).toBe(false);
  });

  it('is done in one file only', () => {
    const found = sourceFiles(SRC_ROOT)
      .filter((file) => !file.includes(`${path.sep}migrations${path.sep}`) && picksNewestItself(codeOf(file)))
      .map((file) => path.relative(SRC_ROOT, file).split(path.sep).join('/'));
    expect(found).toEqual(['shared/db/currentRun.ts']);
  });
});
