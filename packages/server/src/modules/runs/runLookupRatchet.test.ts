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
  'modules/runs/SqliteRunRepository.ts': [2, 'the one place that says what the newest and the last started run are; the worktree of a workflow run a Unit execution must not make again is that of the newest'],
  'modules/tasks/SqliteTaskRepository.ts': [5, 'the task view shows the newest run; the delegating methods'],
  'modules/tasks/Task.ts': [4, 'the interface'],
  'modules/threads/SqliteThreadViewRepository.ts': [2, 'the thread view shows the newest run and its status, as the task view does; reads only'],
  'shared/db/currentRun.ts': [1, 'the one place that says it in SQL'],
  // A request from a person about the task as it is shown to them: asked once, at its entry.
  'modules/tasks/routes.ts': [2, 'PUT and retry write what is shown'],
  'modules/tasks/execution/executionApprovalView.ts': [1, 'what a person is shown to approve is kept on the run the task shows'],
  'modules/held-answers/sources/executionApprovalSource.ts': [1, 'the list and detail tell whether the requested run is the current one, against the one current-run SQL definition'],
  'modules/tasks/TaskThreadRunCloser.ts': [3, 'archiving a thread writes the run the task shows, for the status change of a denied approval and for the archive itself, and stops it when it is a workflow run'],
  'modules/held-answers/sources/runDecisionSource.ts': [2, 'the list and detail each resolve the requested run against the one current-run SQL definition'],
  'modules/tasks/execution/ExecutionApprovalDecision.ts': [4, 'a decision is about what is waiting, i.e. shown; asked once per decision, and an answer sent again is compared with the run shown now'],
  'modules/tasks/execution/PlanDecision.ts': [1, 'a plan decision continues the run the task showed at the route entry'],
  'modules/tasks/execution/QuestionAnswer.ts': [1, 'an answer continues the run the task showed at the route entry'],
  // The start of an operation that goes on with a run.
  'modules/tasks/execution/ExecuteTaskUseCase.ts': [6, 'execute: refusals on the run its caller picked (the shown one for legacy, a new legacy successor for finished steps), a successor only for an approval block, the start; a follow-up goes on and is refused while a successor waits'],
  'modules/tasks/execution/ExecutionGate.ts': [1, "an execution's gate uses the run its caller picked and blocks a successor; any other is given its run"],
  'modules/tasks/TaskRestoreService.ts': [2, 'a restore reads the run the task shows when called and goes on with the run the task was archived with'],
  'modules/windows/WindowRespawnService.ts': [2, 'a respawn or legacy recovery fixes the run of the worker once, when it begins'],
  'modules/tasks/recovery/RecoverStuckTasksUseCase.ts': [2, 'recovery selects the run when queued, re-reads and pins it when its turn comes, and carries it to the resume'],
  // Rows made for what is current while the per-task lock is held and the run was checked, or for a person's action.
  'modules/windows/SqliteWindowRepository.ts': [1, 'a window is looked up for the task current run only when a legacy run is recorded'],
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
const RUNS_ONLY = '(?:(?:main)\\s*\\.\\s*)?(?:"runs"|\\[runs\\]|`runs`|(?:runs))(?![A-Za-z0-9_])';
const RUN_TABLE = '(?:(?:main)\\s*\\.\\s*)?(?:"(?:runs|run_snapshots)"|\\[(?:runs|run_snapshots)\\]|`(?:runs|run_snapshots)`|(?:runs|run_snapshots))(?![A-Za-z0-9_])';
const NEWEST_IN_SQL = (literal: string): boolean => new RegExp(`\\b(?:FROM|JOIN|UPDATE)\\s+${RUNS_ONLY}`, 'i').test(literal) && /\bDESC\b|\bMAX\s*\(/i.test(literal);
const NEWEST_IN_TS = /\.number\b[^\n;]*\s[-<>]=?\s[^\n;]*\.number\b|Math\.max\([^\n;]*\.number\b/;

const picksNewestItself = (code: string): boolean => (code.match(LITERAL) ?? []).some(NEWEST_IN_SQL) || NEWEST_IN_TS.test(code);

describe('saying which run is the newest', () => {
  it('is noticed in the forms it could take', () => {
    expect(picksNewestItself("db.prepare('UPDATE runs SET x = 1 WHERE id = (SELECT id FROM runs ORDER BY number DESC LIMIT 1)')")).toBe(true);
    expect(picksNewestItself('db.prepare(`SELECT MAX(id)\n FROM runs WHERE task_id = ?`)')).toBe(true);
    expect(picksNewestItself('db.prepare(`SELECT MAX(id) FROM "runs" WHERE task_id = ?`)')).toBe(true);
    expect(picksNewestItself("db.prepare('SELECT id FROM main.runs ORDER BY number DESC LIMIT 1')")).toBe(true);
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

/**
 * A write to `runs` or `run_snapshots` is made in one place (modules/runs/runWrite.ts), which judges the run's engine
 * inside the same transaction: `writeRun` for a `legacy` run, `writeStepsRun` for a `steps` run. SQL that updates, inserts or deletes them anywhere else could go around that guard, so
 * every such literal has to sit inside a `writeRun(...)` or `writeStepsRun(...)` call. Making a new run row has its own function `createRun`,
 * which is allowed to do `INSERT INTO runs` and nothing else.
 */
const WRITES_RUNS = new RegExp('\\b(?:UPDATE(?:\\s+OR\\s+\\w+)?|INSERT(?:\\s+OR\\s+\\w+)?\\s+INTO|REPLACE\\s+INTO|DE' + `LETE\\s+FROM)\\s+${RUN_TABLE}`, 'i');
const WRITES_RUNS_ALL = new RegExp(WRITES_RUNS.source, 'gi');
/** An insert that can change a row that is already there. */
const REPLACES_A_ROW = /\bREPLACE\b|\bON\s+CONFLICT\b[\s\S]*\bDO\s+UPDATE\b/i;
const INSERT_INTO_RUNS = new RegExp('\\bINSERT(?:\\s+OR\\s+\\w+)?\\s+INTO\\s+' + RUNS_ONLY, 'i');

function skipString(code: string, start: number): number {
  const quote = code[start];
  let i = start + 1;
  while (i < code.length) {
    if (code[i] === '\\') { i += 2; continue; }
    if (code[i] === quote) return i + 1;
    i++;
  }
  return code.length;
}

/** The [start, end] ranges of calls to `name(...)`, with nested parentheses and strings skipped. */
function callSpans(code: string, name: string): Array<[number, number]> {
  const spans: Array<[number, number]> = [];
  const identifier = /[A-Za-z0-9_$]/;
  let i = 0;
  while (i < code.length) {
    if (code.startsWith('//', i)) {
      const next = code.indexOf('\n', i);
      i = next < 0 ? code.length : next + 1;
      continue;
    }
    if (code.startsWith('/*', i)) {
      const next = code.indexOf('*/', i + 2);
      i = next < 0 ? code.length : next + 2;
      continue;
    }
    if (code[i] === "'" || code[i] === '"' || code[i] === '`') { i = skipString(code, i); continue; }
    if (code.startsWith(name, i) && (i === 0 || !identifier.test(code[i - 1])) && !identifier.test(code[i + name.length] ?? '')) {
      let open = i + name.length;
      while (/\s/.test(code[open] ?? '')) open++;
      if (code[open] === '(') {
        let depth = 1;
        let k = open + 1;
        while (k < code.length && depth > 0) {
          if (code.startsWith('//', k)) {
            const next = code.indexOf('\n', k);
            k = next < 0 ? code.length : next + 1;
            continue;
          }
          if (code.startsWith('/*', k)) {
            const next = code.indexOf('*/', k + 2);
            k = next < 0 ? code.length : next + 2;
            continue;
          }
          if (code[k] === "'" || code[k] === '"' || code[k] === '`') { k = skipString(code, k); continue; }
          if (code[k] === '(') depth++;
          else if (code[k] === ')') depth--;
          k++;
        }
        if (depth === 0) {
          spans.push([i, k - 1]);
          i = k;
          continue;
        }
      }
    }
    i++;
  }
  return spans;
}

function writesRunsItself(code: string): boolean {
  const writeSpans = [...callSpans(code, 'writeRun'), ...callSpans(code, 'writeStepsRun')];
  const createSpans = callSpans(code, 'createRun');
  for (const match of code.matchAll(LITERAL)) {
    const literal = match[0];
    if (!WRITES_RUNS.test(literal)) continue;
    const at = match.index ?? 0;
    if (writeSpans.some(([start, end]) => at >= start && at <= end)) continue;
    if (createSpans.some(([start, end]) => at >= start && at <= end)) {
      const writes = [...literal.matchAll(WRITES_RUNS_ALL)].map((found) => found[0]);
      if (writes.every((write) => INSERT_INTO_RUNS.test(write) && !/run_snapshots/i.test(write)) && !REPLACES_A_ROW.test(literal)) continue;
    }
    return true;
  }
  return false;
}

const METHOD_DECL = /^ {2}(?:(?:private|public|protected|static|async)\s+)*([A-Za-z_$][\w$]*)\s*(?:<[^>]*>)?\s*\(/gm;

function enclosingMember(code: string, at: number): string | null {
  let name: string | null = null;
  for (const match of code.slice(0, at).matchAll(METHOD_DECL)) name = match[1] ?? null;
  return name;
}

function archivedStatusWriteSites(code: string): string[] {
  const sites: string[] = [];
  for (const [start, end] of callSpans(code, 'writeRun')) {
    if (/\barchivedStatusWrite\b/.test(code.slice(start, end + 1))) {
      sites.push(enclosingMember(code, start) ?? '<unknown>');
    }
  }
  return sites;
}

describe('writing to runs', () => {
  it('is noticed in the forms it could take, and only inside writeRun or as createRun insert', () => {
    expect(writesRunsItself("db.prepare('UPDATE runs SET x = 1 WHERE id = ?').run(1)")).toBe(true);
    expect(writesRunsItself("db.prepare(`INSERT INTO runs (task_id) VALUES (?)`)")).toBe(true);
    expect(writesRunsItself("db.prepare('" + 'DE' + 'LETE FROM runs WHERE id = ?' + "')")).toBe(true);
    expect(writesRunsItself("db.prepare('UPDATE \"runs\" SET x = 1 WHERE id = ?').run(1)")).toBe(true);
    expect(writesRunsItself("db.prepare('UPDATE [runs] SET x = 1 WHERE id = ?').run(1)")).toBe(true);
    expect(writesRunsItself("db.prepare('UPDATE main.runs SET x = 1 WHERE id = ?').run(1)")).toBe(true);
    expect(writesRunsItself("db.prepare('INSERT INTO run_snapshots (run_id) VALUES (?)').run(1)")).toBe(true);
    expect(writesRunsItself("db.prepare('UPDATE main.\"runs\" SET x = 1 WHERE id = ?')")).toBe(true);
    expect(writesRunsItself("writeRun(db, run, () => db.prepare('UPDATE runs SET x = 1 WHERE id = ?').run(1))")).toBe(false);
    expect(writesRunsItself("writeRun(db, run, () => db.prepare(`UPDATE runs SET x = (${list.join(', ')}) WHERE id = ?`))")).toBe(false);
    expect(writesRunsItself("writeRun(db, run, () => db.prepare('INSERT INTO run_snapshots (run_id) VALUES (?)').run(run.runId))")).toBe(false);
    expect(writesRunsItself("writeStepsRun(db, run, () => db.prepare('UPDATE runs SET x = 1 WHERE id = ?').run(1))")).toBe(false);
    expect(writesRunsItself("createRun(db, () => db.prepare('INSERT INTO runs (task_id) VALUES (?)').run(1))")).toBe(false);
    expect(writesRunsItself("createRun(db, () => db.prepare('INSERT INTO \"runs\" (task_id) VALUES (?)').run(1))")).toBe(false);
    expect(writesRunsItself("createRun(db, () => db.prepare('UPDATE runs SET x = 1 WHERE id = ?').run(1))")).toBe(true);
    expect(writesRunsItself("createRun(db, () => db.prepare('INSERT OR REPLACE INTO runs (id) VALUES (?)').run(1))")).toBe(true);
    expect(writesRunsItself("createRun(db, () => db.prepare('INSERT INTO runs (id) VALUES (1) ON CONFLICT(id) DO UPDATE SET status = 1').run())")).toBe(true);
    expect(writesRunsItself("createRun(db, () => db.prepare('INSERT INTO run_snapshots (run_id) VALUES (?)').run(1))")).toBe(true);
  });

  it('happens only inside writeRun, except a new run row made by createRun', () => {
    const found = sourceFiles(SRC_ROOT)
      .filter((file) => !file.includes(`${path.sep}migrations${path.sep}`) && writesRunsItself(codeOf(file)))
      .map((file) => path.relative(SRC_ROOT, file).split(path.sep).join('/'));
    expect(found).toEqual([]);
  });

  it('passes no null run to writeRun or writeStepsRun, and uses createRun to make a run', () => {
    const callers = sourceFiles(SRC_ROOT)
      .filter((file) => !file.includes(`${path.sep}migrations${path.sep}`))
      .filter((file) => /\bwrite(?:Steps)?Run\s*\(\s*[^,]+,\s*null\s*,/.test(codeOf(file)))
      .map((file) => path.relative(SRC_ROOT, file).split(path.sep).join('/'));
    expect(callers).toEqual([]);
  });

  it('uses archivedStatusWrite only at the five pinned writeRun sites', () => {
    // The name anywhere else would be an option made outside the call, which the sites below do not show.
    const named = sourceFiles(SRC_ROOT)
      .filter((file) => /\barchivedStatusWrite\b/.test(codeOf(file)))
      .map((file) => path.relative(SRC_ROOT, file).split(path.sep).join('/')).sort();
    expect(named).toEqual(['modules/runs/runWrite.ts', 'modules/tasks/SqliteTaskRepository.ts']);
    const sites = Object.fromEntries(sourceFiles(SRC_ROOT)
      .map((file) => [path.relative(SRC_ROOT, file).split(path.sep).join('/'), archivedStatusWriteSites(codeOf(file))] as const)
      .filter(([, found]) => found.length > 0)
      .sort(([a], [b]) => a.localeCompare(b)));
    expect(sites).toEqual({
      'modules/tasks/SqliteTaskRepository.ts': [
        'updateRun',
        'consumePendingApproval',
        'updateStatus',
        // Archiving a thread writes the latest run's status without making a run.
        'updateLatestRunStatus',
        'updateStatusIfWindowMatches',
      ],
    });
  });
});
