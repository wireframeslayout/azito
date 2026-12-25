import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import type { SecretFileGuard } from '../../os/secretFileGuard';
import { buildGeneration, GenerationBuildError } from './build';
import { GENERATION_CHECKS, type GenerationCheck } from './checks';
import { listTables, quoteIdentifier } from './contentHash';
import { ensurePrivateFile } from './privateFile';

export interface RehearsalInput {
  /** The database to practise on. It is opened read-only. */
  source: string;
  /** The only place copies are written to; a folder of the rehearsal's own is made in it and removed again. */
  workDir: string;
  secretFileGuard: SecretFileGuard;
  checks?: readonly GenerationCheck[];
}

/** Numbers and pass/fail only: nothing that was stored in the database. */
export interface RehearsalReport {
  passed: boolean;
  checks: Array<{ name: string; passed: boolean }>;
  /** Rows per table before and after; null when the table did not exist. */
  rows: Array<{ table: string; before: number | null; after: number | null }>;
  /** Why it did not pass: table names, columns and row ids. */
  failure: string | null;
  milliseconds: number;
}

function countRows(file: string): Map<string, number> {
  const db = new Database(file, { fileMustExist: true });
  try {
    const count = (table: string): number => (db.prepare(`SELECT COUNT(*) AS n FROM ${quoteIdentifier(table)}`).get() as { n: number }).n;
    return new Map(listTables(db).map((table) => [table, count(table)]));
  } finally {
    db.close();
  }
}

async function copyReadOnly(source: string, destination: string, guard: SecretFileGuard): Promise<void> {
  ensurePrivateFile(destination, guard);
  const db = new Database(source, { readonly: true, fileMustExist: true });
  try {
    await db.backup(destination);
  } finally {
    db.close();
  }
}

/** A migration that fails logs the error it got, which may quote stored data. */
async function withoutLogs<T>(run: () => Promise<T>): Promise<T> {
  const { log, warn, error } = console;
  console.log = console.warn = console.error = () => undefined;
  try {
    return await run();
  } finally {
    Object.assign(console, { log, warn, error });
  }
}

function recorded(checks: readonly GenerationCheck[], results: RehearsalReport['checks']): GenerationCheck[] {
  return checks.map((check) => ({
    name: check.name,
    run(input) {
      try {
        check.run(input);
        results.push({ name: check.name, passed: true });
      } catch (err) {
        results.push({ name: check.name, passed: false });
        // A check says what it found with a plain Error. Anything else is a fault inside it, whose message may quote a value.
        throw (err as Error).constructor === Error ? err : new Error(describeFailure(err));
      }
    },
  }));
}

function describeFailure(err: unknown): string {
  // A check's message is written to name places only; any other error's message is not.
  if (err instanceof GenerationBuildError) return err.message;
  const { name, code } = err as NodeJS.ErrnoException;
  return `${name}${code ? ` (${code})` : ''}; the message is withheld because it may quote stored data`;
}

async function buildCopy(copy: string, target: string, input: RehearsalInput, checks: GenerationCheck[]): Promise<void> {
  const held = { file: copy, backup: (destination: string) => copyReadOnly(copy, destination, input.secretFileGuard), close: async () => undefined };
  await withoutLogs(() => buildGeneration({ target, source: held, sources: {}, secretFileGuard: input.secretFileGuard, checks }));
}

/** Builds the current generation from a copy of `source`, reports, and removes everything it wrote. */
export async function rehearseGeneration(input: RehearsalInput): Promise<RehearsalReport> {
  const started = Date.now();
  fs.mkdirSync(input.workDir, { recursive: true, mode: 0o700 });
  const own = fs.mkdtempSync(path.join(input.workDir, 'rehearsal-'));
  const remove = (): void => fs.rmSync(own, { recursive: true, force: true, maxRetries: 5, retryDelay: 100 });
  const interrupted = (): void => { remove(); process.exit(130); };
  process.once('SIGINT', interrupted);
  process.once('SIGTERM', interrupted);
  const checks: RehearsalReport['checks'] = [];
  let before = new Map<string, number>();
  let after = new Map<string, number>();
  let failure: string | null = null;
  try {
    const copy = path.join(own, 'source.db');
    const target = path.join(own, 'target.db');
    await copyReadOnly(input.source, copy, input.secretFileGuard);
    before = countRows(copy);
    await buildCopy(copy, target, input, recorded(input.checks ?? GENERATION_CHECKS, checks));
    after = countRows(target);
  } catch (err) {
    failure = describeFailure(err);
  } finally {
    remove();
    process.off('SIGINT', interrupted);
    process.off('SIGTERM', interrupted);
  }
  const tables = [...new Set([...before.keys(), ...after.keys()])].sort();
  const rows = tables.map((table) => ({ table, before: before.get(table) ?? null, after: after.get(table) ?? null }));
  return { passed: failure === null, checks, rows, failure, milliseconds: Date.now() - started };
}

export function formatReport(report: RehearsalReport): string {
  const cell = (n: number | null): string => (n === null ? '-' : String(n));
  return [
    ...report.checks.map((c) => `${c.passed ? 'PASS' : 'FAIL'}  ${c.name}`),
    ...report.rows.map((r) => `rows  ${r.table}: ${cell(r.before)} -> ${cell(r.after)}`),
    ...(report.failure ? [`reason: ${report.failure}`] : []),
    `result: ${report.passed ? 'PASS' : 'FAIL'} (${report.milliseconds} ms)`,
  ].join('\n');
}
