import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import type { SecretFileGuard } from '../../os/secretFileGuard';
import type { OpenDatabaseOptions, SqliteDatabase } from '../Database';
import { buildGeneration, removeLeftoverBuilds, type BuildStep } from './build';
import { hashContent } from './contentHash';
import { CURRENT_GENERATION, existingPreviousGenerations, generationDbPath } from './generations';
import type { HeldDatabase, LockHolder } from './lockHolder';
import { ensurePrivateFile } from './privateFile';
import { withSnapshot } from './snapshot';
import { readRecord, sameStamp, setSources, stampOf, type GenerationRecord, type SourceBaseline } from './record';
import { describeSummary, summarize, type DatabaseSummary } from './summary';

export interface GenerationInput {
  /** `DataPaths.db`: generation 1's path, from which the others are named. */
  dbPath: string;
  secretFileGuard: SecretFileGuard;
  /** The process that holds the locks. */
  holder: LockHolder;
  /** How long to wait for a process that is still closing the file (a restarted hub). */
  waitMs: number;
  freshLocalDefaultMux?: OpenDatabaseOptions['freshLocalDefaultMux'];
  onStep?: (step: BuildStep) => void;
  /** Asked which generation to continue with when both changed; without it that is an error. */
  choose?: (sides: GenerationSide[]) => Promise<number>;
}

/** An older generation that exists, held, and whether it still holds what it held when the current one was made. */
export interface PreviousGeneration {
  generation: number;
  held: HeldDatabase;
  baseline: SourceBaseline;
  changed: boolean;
}

/** One of the two databases an operator chooses between. */
export interface GenerationSide {
  generation: number;
  file: string;
  summary: DatabaseSummary;
}

/** Both the older and the current generation have data the other lacks: nothing is decided without the operator. */
export class GenerationsDivergedError extends Error {
  constructor(message: string) {
    super(message);
    this.name = 'GenerationsDivergedError';
  }
}

/** Reads (or changes the record of) the current generation's file without applying anything to it. */
export function withCurrentDatabase<T>(dbPath: string, use: (db: SqliteDatabase) => T): T {
  const db = new Database(generationDbPath(dbPath, CURRENT_GENERATION), { fileMustExist: true });
  try {
    return use(db);
  } finally {
    db.close();
  }
}

function requireRecord(dbPath: string): GenerationRecord {
  const record = withCurrentDatabase(dbPath, readRecord);
  if (!record) throw new Error(`${generationDbPath(dbPath, CURRENT_GENERATION)} has no generation record: it was not made by this program. Move it aside and start again`);
  return record;
}

/** Without a recorded baseline the two cannot be compared, which counts as changed. */
async function inspect(input: GenerationInput, generation: number, held: HeldDatabase, recorded: SourceBaseline | undefined): Promise<PreviousGeneration> {
  const stamp = stampOf(held.file);
  if (recorded && sameStamp(recorded.stamp, stamp)) return { generation, held, baseline: recorded, changed: false };
  const hash = await withSnapshot(held, generationDbPath(input.dbPath, CURRENT_GENERATION), input.secretFileGuard, hashContent);
  return { generation, held, baseline: { hash, stamp }, changed: recorded?.hash !== hash };
}

export async function closePrevious(previous: PreviousGeneration[]): Promise<void> {
  for (const { held } of previous) await held.close();
}

/** Holds every older generation and compares each with `record` (null: no current generation yet). */
export async function holdPreviousGenerations(input: GenerationInput, record: GenerationRecord | null): Promise<PreviousGeneration[]> {
  const held: PreviousGeneration[] = [];
  try {
    for (const generation of existingPreviousGenerations(input.dbPath)) {
      const file = generationDbPath(input.dbPath, generation);
      ensurePrivateFile(file, input.secretFileGuard);
      const database = await input.holder.hold(file, input.waitMs);
      try {
        held.push(await inspect(input, generation, database, record?.sources[String(generation)]));
      } catch (err) {
        await database.close();
        throw err;
      }
    }
    return held;
  } catch (err) {
    await closePrevious(held);
    throw err;
  }
}

export function baselinesOf(previous: PreviousGeneration[]): Record<string, SourceBaseline> {
  return Object.fromEntries(previous.map((p) => [String(p.generation), p.baseline]));
}

/** Builds the current generation from `source` (the newest older one unless named), recording every older one. */
export function buildFrom(input: GenerationInput, previous: PreviousGeneration[], source = previous.at(-1)): Promise<void> {
  return buildGeneration({
    target: generationDbPath(input.dbPath, CURRENT_GENERATION),
    source: source?.held ?? null,
    sources: baselinesOf(previous),
    secretFileGuard: input.secretFileGuard,
    freshLocalDefaultMux: input.freshLocalDefaultMux,
    onStep: input.onStep,
  });
}

/** Carries out the operator's choice: the current generation keeps its data, or an older one is copied again. */
export async function applyChoice(input: GenerationInput, previous: PreviousGeneration[], generation: number): Promise<void> {
  if (generation === CURRENT_GENERATION) {
    withCurrentDatabase(input.dbPath, (db) => setSources(db, baselinesOf(previous)));
    return;
  }
  const source = previous.find((p) => p.generation === generation);
  if (!source) throw new Error(`There is no database of generation ${generation}`);
  await buildFrom(input, previous, source);
}

async function sidesOf(input: GenerationInput, changed: PreviousGeneration[]): Promise<GenerationSide[]> {
  const current = generationDbPath(input.dbPath, CURRENT_GENERATION);
  const sides: GenerationSide[] = [{ generation: CURRENT_GENERATION, file: current, summary: withCurrentDatabase(input.dbPath, summarize) }];
  for (const p of changed) {
    sides.push({ generation: p.generation, file: p.held.file, summary: await withSnapshot(p.held, current, input.secretFileGuard, summarize) });
  }
  return sides;
}

function divergedMessage(sides: GenerationSide[]): string {
  const [current, ...older] = sides;
  return [
    'An older AZITO version has changed its database after this version started to use its own, so both have data the other lacks.',
    ...sides.map((side) => `  generation ${side.generation} (${path.basename(side.file)}): ${describeSummary(side.summary)}`),
    'Choose the one to continue with (the two are not merged; the other is kept):',
    `  azito db choose ${current.generation}   keep this version's database; the older version's newer changes stay in its own file`,
    `  azito db choose ${older.at(-1)!.generation}   copy the older database again; this version's current file is kept aside`,
  ].join('\n');
}

async function reconcile(input: GenerationInput, record: GenerationRecord, previous: PreviousGeneration[]): Promise<void> {
  const changed = previous.filter((p) => p.changed);
  if (changed.length === 0) {
    // The content is the same: remember the new size and time so that the next start does not copy and hash it again.
    withCurrentDatabase(input.dbPath, (db) => setSources(db, { ...record.sources, ...baselinesOf(previous) }));
    return;
  }
  if (record.confirmedAt === null) {
    console.log('[db] The older database changed before this version was confirmed: copying it again');
    await buildFrom(input, previous);
    return;
  }
  const sides = await sidesOf(input, changed);
  if (!input.choose) throw new GenerationsDivergedError(divergedMessage(sides));
  const chosen = await input.choose(sides);
  // The answer can take hours. Without the locks all that time an older hub may have written: compare again, do not apply.
  await input.holder.verifyHeld(previous.map((p) => p.held.file));
  await applyChoice(input, previous, chosen);
}

/**
 * The one entry that decides which database this version uses, run while holding the hub's run lock. When it returns, the
 * current generation's file is there and every older one is held: the caller keeps them held for as long as it runs.
 */
export async function ensureCurrentGeneration(input: GenerationInput): Promise<HeldDatabase[]> {
  const target = generationDbPath(input.dbPath, CURRENT_GENERATION);
  removeLeftoverBuilds(target);
  if (fs.existsSync(target)) ensurePrivateFile(target, input.secretFileGuard);
  const record = fs.existsSync(target) ? requireRecord(input.dbPath) : null;
  const previous = await holdPreviousGenerations(input, record);
  try {
    if (record) await reconcile(input, record, previous);
    else await buildFrom(input, previous);
  } catch (err) {
    await closePrevious(previous);
    throw err;
  }
  return previous.map((p) => p.held);
}
