import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import { hasMasterKey } from '../../crypto/SecretBox';
import type { SecretFileGuard } from '../../os/secretFileGuard';
import { applyMigrations, type OpenDatabaseOptions, type SqliteDatabase } from '../Database';
import { foreignKeyViolations, GENERATION_CHECKS, sealedValues, takeBaseline, type GenerationCheck } from './checks';
import { listTables } from './contentHash';
import { CURRENT_GENERATION, FIRST_MIGRATION_OF_GENERATION } from './generations';
import type { HeldDatabase } from './lockHolder';
import { ensurePrivateFile } from './privateFile';
import { temporaryName, TMP_MARK } from './snapshot';
import { stampOf, writeRecord, type SourceBaseline } from './record';

export type BuildStep = 'copy' | 'migrate' | 'check' | 'record' | 'set-aside' | 'rename' | 'done';

export interface BuildInput {
  /** The file of the current generation to make. */
  target: string;
  /** The older generation to copy, held by the caller; null for a new install. */
  source: HeldDatabase | null;
  /** Baselines of every older generation that exists, to record. */
  sources: Record<string, SourceBaseline>;
  secretFileGuard: SecretFileGuard;
  freshLocalDefaultMux?: OpenDatabaseOptions['freshLocalDefaultMux'];
  checks?: readonly GenerationCheck[];
  /** Told when a step begins. */
  onStep?: (step: BuildStep) => void;
}

/** A build that did not finish; the older generation is as it was and the current one, if any, too. */
export class GenerationBuildError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GenerationBuildError';
  }
}

const RENAME_ATTEMPTS = 20;
const RENAME_WAIT_MS = 250;
const RETRIABLE = new Set(['EPERM', 'EACCES', 'EBUSY']);

/** Temporary files of builds that did not finish. Call only while holding the hub's run lock. */
export function removeLeftoverBuilds(target: string): void {
  const prefix = `${path.basename(target)}${TMP_MARK}`;
  for (const name of fs.readdirSync(path.dirname(target))) {
    if (name.startsWith(prefix)) fs.rmSync(path.join(path.dirname(target), name), { force: true });
  }
}

function assertFreeSpace(target: string, source: string): void {
  const needed = 2 * (fs.statSync(source).size + (fs.statSync(`${source}-wal`, { throwIfNoEntry: false })?.size ?? 0));
  const disk = fs.statfsSync(path.dirname(target));
  const free = disk.bavail * disk.bsize;
  if (free < needed) {
    throw new GenerationBuildError(`Not enough free space to copy ${source}: ${Math.ceil(needed / 1e6)} MB needed, ${Math.floor(free / 1e6)} MB free`);
  }
}

/** Never creates a key: data sealed with a key that is not here stops the build. */
function assertKeyForSealed(db: SqliteDatabase): void {
  if (sealedValues(db).length > 0 && !hasMasterKey()) {
    throw new GenerationBuildError('The database holds encrypted values but there is no master key (master.key or AZITO_MASTER_KEY). Put the key back and start again');
  }
}

/** Read before anything is applied; a new install has no table of them yet. */
function appliedMigrations(db: SqliteDatabase): Set<number> {
  if (!listTables(db).includes('_migrations')) return new Set();
  return new Set((db.prepare('SELECT version FROM _migrations').all() as Array<{ version: number }>).map((r) => r.version));
}

function migrateAndCheck(copy: SqliteDatabase, input: BuildInput): void {
  const step = input.onStep ?? (() => undefined);
  const options = { freshLocalDefaultMux: input.freshLocalDefaultMux };
  step('migrate');
  assertKeyForSealed(copy);
  const sourceViolations = foreignKeyViolations(copy);
  const appliedBefore = appliedMigrations(copy);
  applyMigrations(copy, options, FIRST_MIGRATION_OF_GENERATION[CURRENT_GENERATION]);
  const baseline = takeBaseline(copy);
  applyMigrations(copy, options);
  step('check');
  for (const check of input.checks ?? GENERATION_CHECKS) {
    try {
      check.run({ copy, baseline, sourceViolations, appliedBefore });
    } catch (err) {
      throw new GenerationBuildError(`The migrated copy failed the ${check.name} check: ${(err as Error).message}`);
    }
  }
  if (sourceViolations.size > 0) console.warn(`[db] ${sourceViolations.size} broken reference(s) were already in the source and are kept as they are`);
}

/** Fills `tmp` with the finished database, as one file (no WAL), its record included. */
function finishCopy(tmp: string, input: BuildInput): void {
  const copy = new Database(tmp);
  try {
    copy.pragma('foreign_keys = ON');
    // A new install, or an older file nothing was ever written to: there is nothing to confirm.
    const fresh = !listTables(copy).includes('_migrations');
    migrateAndCheck(copy, input);
    input.onStep?.('record');
    const createdAt = new Date().toISOString();
    writeRecord(copy, {
      generation: CURRENT_GENERATION, createdAt, sources: input.sources, updateRun: null,
      confirmedAt: fresh ? createdAt : null, confirmedBy: fresh ? 'new-install' : null,
    });
    const mode = copy.pragma('journal_mode = DELETE', { simple: true });
    if (mode !== 'delete') throw new GenerationBuildError(`Could not fold the WAL of the copy into it (journal mode ${String(mode)})`);
  } finally {
    copy.close();
  }
}

/** Renames with a few retries: on Windows a scanner may hold a new file for a moment. */
export async function renameWithRetry(from: string, to: string, rename: typeof fs.renameSync = fs.renameSync): Promise<void> {
  for (let attempt = 1; ; attempt++) {
    try {
      rename(from, to);
      return;
    } catch (err) {
      const code = (err as NodeJS.ErrnoException).code ?? '';
      if (!RETRIABLE.has(code) || attempt >= RENAME_ATTEMPTS) throw err;
      await new Promise((resolve) => setTimeout(resolve, RENAME_WAIT_MS));
    }
  }
}

/**
 * Moves an existing current-generation file out of the way, keeping it. Its WAL is folded in first, so that one file holds all
 * of it and no `-wal` is left to be read as the next file's.
 */
async function setAside(target: string): Promise<void> {
  const stamp = new Date().toISOString().replace(/[:.]/g, '-');
  const aside = `${target}.replaced-${stamp}`;
  if (fs.existsSync(target)) {
    const old = new Database(target);
    try {
      old.pragma('journal_mode = DELETE');
    } finally {
      old.close();
    }
    await renameWithRetry(target, aside);
    console.log(`[db] The previous ${path.basename(target)} is kept as ${aside}`);
  }
  for (const suffix of ['-wal', '-shm', '-journal']) {
    if (fs.existsSync(`${target}${suffix}`)) await renameWithRetry(`${target}${suffix}`, `${aside}${suffix}`);
  }
}

/**
 * Makes `target`: copy the source, migrate the copy, check it, and only then give it its name. Whatever fails or however the
 * process ends, the source is unchanged and `target` is either not there or whole.
 */
export async function buildGeneration(input: BuildInput): Promise<void> {
  const tmp = temporaryName(input.target);
  try {
    input.onStep?.('copy');
    if (input.source) assertFreeSpace(input.target, input.source.file);
    ensurePrivateFile(tmp, input.secretFileGuard);
    if (input.source) await input.source.backup(tmp);
    finishCopy(tmp, input);
    input.onStep?.('set-aside');
    await setAside(input.target);
    input.onStep?.('rename');
    await renameWithRetry(tmp, input.target);
    input.onStep?.('done');
  } catch (err) {
    // The temporary file of a failed rename is kept for a look; the next start removes it.
    if (!(err as NodeJS.ErrnoException).syscall?.startsWith('rename')) fs.rmSync(tmp, { force: true });
    throw err;
  }
}
