import fs from 'fs';
import Database from 'better-sqlite3';
import { initSecretBox } from '../shared/crypto/SecretBox';
import { getLegacyPaths, resolveDataDir, type DataPaths } from '../shared/dataDir';
import { applyChoice, holdPreviousGenerations, withCurrentDatabase } from '../shared/db/generation/currentGeneration';
import { CURRENT_GENERATION, existingPreviousGenerations, generationDbPath } from '../shared/db/generation/generations';
import { LockHolder } from '../shared/db/generation/lockHolder';
import { openHubData } from '../shared/db/generation/openHubData';
import { confirmRecord, readRecord } from '../shared/db/generation/record';
import { acquireRunLock } from '../shared/db/generation/runLock';
import { describeSummary, summarize } from '../shared/db/generation/summary';
import type { HostEnv } from '../shared/os/hostEnv';
import type { SecretFileGuard } from '../shared/os/secretFileGuard';
import { clearRollbackState } from '../modules/system/generation/rollbackState';
import { createUpdateEvidence, operatorConfirmRefusal } from '../modules/system/generation/updateEvidence';

const USAGE = `Usage: azito db <command>

  status        Show this version's database and the older ones
  prepare       Build this version's database from the older one without starting the hub (the hub has to be stopped)
  confirm       Use this version: allows startup recovery and new runs after an upgrade
  choose <n>    When both an older and this version's database changed: continue with generation <n> (the other is kept)`;

const LOCK_WAIT_MS = 5000;

function describeFile(file: string): string {
  if (!fs.existsSync(file)) return 'not there';
  try {
    const db = new Database(file, { readonly: true, timeout: 200 });
    try {
      return describeSummary(summarize(db));
    } finally {
      db.close();
    }
  } catch (err) {
    if ((err as { code?: string }).code?.startsWith('SQLITE_BUSY')) return 'held by the running hub';
    throw err;
  }
}

function status(paths: DataPaths): void {
  const current = generationDbPath(paths.db, CURRENT_GENERATION);
  console.log(`This version uses generation ${CURRENT_GENERATION}: ${current}`);
  console.log(`  ${describeFile(current)}`);
  if (fs.existsSync(current)) {
    const record = withCurrentDatabase(paths.db, readRecord);
    console.log(`  confirmed: ${record?.confirmedAt ? `${record.confirmedAt} (${record.confirmedBy})` : 'no'}`);
  }
  for (const generation of existingPreviousGenerations(paths.db)) {
    const file = generationDbPath(paths.db, generation);
    console.log(`Generation ${generation}: ${file}\n  ${describeFile(file)}`);
  }
}

async function prepare(paths: DataPaths, guard: SecretFileGuard): Promise<void> {
  const data = await openHubData({ paths, legacy: getLegacyPaths(), secretFileGuard: guard, waitMs: LOCK_WAIT_MS });
  await data.release();
  console.log(`Ready: ${data.dbPath}`);
}

async function confirm(paths: DataPaths, host: HostEnv, guard: SecretFileGuard, bundleRoot: string | null): Promise<void> {
  if (!fs.existsSync(generationDbPath(paths.db, CURRENT_GENERATION))) throw new Error('There is no database of this version yet: start the hub or run `azito db prepare`');
  const refusal = await operatorConfirmRefusal(createUpdateEvidence({ dataPaths: paths, hostEnv: host, secretFileGuard: guard, bundleRoot }));
  if (refusal) throw new Error(refusal);
  withCurrentDatabase(paths.db, (db) => confirmRecord(db, 'operator'));
  // A rollback that was cut off and is not wanted any more would keep new runs closed.
  clearRollbackState(paths.dir);
  console.log('Confirmed: startup recovery and new runs are allowed.');
}

/** `n` = the current generation keeps it and takes the older ones as they are now; an older `n` is copied again. */
async function choose(paths: DataPaths, guard: SecretFileGuard, generation: number): Promise<void> {
  const holder = new LockHolder();
  try {
    await acquireRunLock(holder, paths.db, guard, LOCK_WAIT_MS);
    initSecretBox(paths.masterKey, guard);
    if (!fs.existsSync(generationDbPath(paths.db, CURRENT_GENERATION))) throw new Error('There is nothing to choose: this version has no database yet');
    const input = { dbPath: paths.db, secretFileGuard: guard, holder, waitMs: LOCK_WAIT_MS };
    await applyChoice(input, await holdPreviousGenerations(input, withCurrentDatabase(paths.db, readRecord)), generation);
  } finally {
    await holder.stop();
  }
  console.log(`Continuing with generation ${generation}.`);
}

export async function dbCommand(argv: string[], host: HostEnv, guard: SecretFileGuard, bundleRoot: string | null): Promise<void> {
  const [command, argument] = argv;
  const generation = Number(argument);
  if (!['status', 'prepare', 'confirm', 'choose'].includes(command ?? '') || (command === 'choose' && !Number.isInteger(generation))) {
    console.log(USAGE);
    process.exitCode = 1;
    return;
  }
  try {
    const paths = resolveDataDir(guard);
    if (command === 'status') status(paths);
    else if (command === 'prepare') await prepare(paths, guard);
    else if (command === 'confirm') await confirm(paths, host, guard, bundleRoot);
    else await choose(paths, guard, generation);
  } catch (err) {
    const message = (err as Error).message;
    console.error(`azito db: ${message}`);
    process.exitCode = 1;
  }
}
