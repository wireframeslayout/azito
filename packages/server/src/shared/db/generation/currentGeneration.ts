import fs from 'fs';
import path from 'path';
import Database from 'better-sqlite3';
import type { SecretFileGuard } from '../../os/secretFileGuard';
import type { OpenDatabaseOptions, SqliteDatabase } from '../Database';
import { buildGeneration, removeLeftoverBuilds, type BuildStep } from './build';
import { hashContent } from './contentHash';
import { CURRENT_GENERATION, existingPreviousGenerations, generationDbPath } from './generations';
import { holdDatabase, type HeldDatabase } from './holdDatabase';
import { readRecord, sameStamp, setSources, stampOf, type GenerationRecord, type SourceBaseline } from './record';
import { describeSummary, summarize } from './summary';

export interface GenerationInput {
  /** `DataPaths.db`: generation 1's path, from which the others are named. */
  dbPath: string;
  secretFileGuard: SecretFileGuard;
  /** How long to wait for a process that is still closing the file (a restarted hub). */
  waitMs: number;
  freshLocalDefaultMux?: OpenDatabaseOptions['freshLocalDefaultMux'];
  onStep?: (step: BuildStep) => void;
}

/** An older generation that exists, held, and whether it still holds what it held when the current one was made. */
export interface PreviousGeneration {
  generation: number;
  held: HeldDatabase;
  baseline: SourceBaseline;
  changed: boolean;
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
function inspect(generation: number, held: HeldDatabase, recorded: SourceBaseline | undefined): PreviousGeneration {
  const stamp = stampOf(held.file);
  if (recorded && sameStamp(recorded.stamp, stamp)) return { generation, held, baseline: recorded, changed: false };
  const hash = hashContent(held.db);
  return { generation, held, baseline: { hash, stamp }, changed: recorded?.hash !== hash };
}

/** Holds every older generation and compares each with `record` (null: no current generation yet). */
export function holdPreviousGenerations(input: GenerationInput, record: GenerationRecord | null): PreviousGeneration[] {
  const held: PreviousGeneration[] = [];
  try {
    for (const generation of existingPreviousGenerations(input.dbPath)) {
      const database = holdDatabase(generationDbPath(input.dbPath, generation), input.waitMs);
      try {
        held.push(inspect(generation, database, record?.sources[String(generation)]));
      } catch (err) {
        database.close();
        throw err;
      }
    }
    return held;
  } catch (err) {
    for (const previous of held) previous.held.close();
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

function divergedMessage(input: GenerationInput, changed: PreviousGeneration[]): string {
  const current = withCurrentDatabase(input.dbPath, summarize);
  const lines = changed.map((p) => `  generation ${p.generation} (${path.basename(p.held.file)}): ${describeSummary(summarize(p.held.db))}`);
  return [
    'An older AZITO version has changed its database after this version started to use its own, so both have data the other lacks.',
    ...lines,
    `  generation ${CURRENT_GENERATION} (${path.basename(generationDbPath(input.dbPath, CURRENT_GENERATION))}): ${describeSummary(current)}`,
    'Choose the one to continue with (the two are not merged; the other is kept):',
    `  azito db choose ${CURRENT_GENERATION}   keep this version's database; the older version's newer changes stay in its own file`,
    `  azito db choose ${changed.at(-1)!.generation}   copy the older database again; this version's current file is kept aside`,
  ].join('\n');
}

async function reconcile(input: GenerationInput, record: GenerationRecord, previous: PreviousGeneration[]): Promise<void> {
  if (!previous.some((p) => p.changed)) {
    // The content is the same: remember the new size and time so that the next start does not hash it again.
    withCurrentDatabase(input.dbPath, (db) => setSources(db, { ...record.sources, ...baselinesOf(previous) }));
    return;
  }
  if (record.confirmedAt !== null) throw new GenerationsDivergedError(divergedMessage(input, previous.filter((p) => p.changed)));
  console.log('[db] The older database changed before this version was confirmed: copying it again');
  await buildFrom(input, previous);
}

/**
 * The one entry that decides which database this version uses, run while holding the hub's run lock. When it returns, the
 * current generation's file is there and every older one is held: the caller keeps them held for as long as it runs.
 */
export async function ensureCurrentGeneration(input: GenerationInput): Promise<HeldDatabase[]> {
  const target = generationDbPath(input.dbPath, CURRENT_GENERATION);
  removeLeftoverBuilds(target);
  const record = fs.existsSync(target) ? requireRecord(input.dbPath) : null;
  const previous = holdPreviousGenerations(input, record);
  try {
    if (record) await reconcile(input, record, previous);
    else await buildFrom(input, previous);
  } catch (err) {
    for (const p of previous) p.held.close();
    throw err;
  }
  return previous.map((p) => p.held);
}
