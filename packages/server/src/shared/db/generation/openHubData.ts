import { initSecretBox } from '../../crypto/SecretBox';
import type { DataPaths, LegacyPaths } from '../../dataDir';
import { migrateDataIfNeeded } from '../../dataMigration';
import { ensureCurrentGeneration, type GenerationInput } from './currentGeneration';
import { CURRENT_GENERATION, generationDbPath } from './generations';
import { acquireRunLock } from './runLock';

export interface HubDataInput extends Omit<GenerationInput, 'dbPath'> {
  paths: DataPaths;
  legacy: LegacyPaths;
}

export interface HubData {
  /** The database to open. */
  dbPath: string;
  /** Lets go of the run lock and the older generations. The hub never calls it: it holds them until it ends. */
  release(): void;
}

/**
 * From the resolved data paths to the database file to open, in this order: take the run lock, bring in data from the old
 * location, pick the generation (building it when needed). Every command that changes a database goes through here.
 */
export async function openHubData(input: HubDataInput): Promise<HubData> {
  const lock = acquireRunLock(input.paths.db, input.secretFileGuard, input.waitMs);
  try {
    await migrateDataIfNeeded(input.paths, input.legacy, input.secretFileGuard);
    initSecretBox(input.paths.masterKey, input.secretFileGuard);
    const held = await ensureCurrentGeneration({ ...input, dbPath: input.paths.db });
    return {
      dbPath: generationDbPath(input.paths.db, CURRENT_GENERATION),
      release: () => {
        for (const database of held) database.close();
        lock.close();
      },
    };
  } catch (err) {
    lock.close();
    throw err;
  }
}
