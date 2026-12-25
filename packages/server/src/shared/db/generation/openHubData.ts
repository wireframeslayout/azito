import { initSecretBox } from '../../crypto/SecretBox';
import type { DataPaths, LegacyPaths } from '../../dataDir';
import { migrateDataIfNeeded } from '../../dataMigration';
import { ensureCurrentGeneration, type GenerationInput } from './currentGeneration';
import { CURRENT_GENERATION, generationDbPath } from './generations';
import { LockHolder } from './lockHolder';
import { acquireRunLock } from './runLock';

export interface HubDataInput extends Omit<GenerationInput, 'dbPath' | 'holder'> {
  paths: DataPaths;
  legacy: LegacyPaths;
}

export interface HubData {
  /** The database to open. */
  dbPath: string;
  /** Lets go of the run lock and the older generations. The hub never calls it: they go when it ends. */
  release(): Promise<void>;
  /**
   * Told when the lock holder process ended on its own: `restored` says whether the locks could be taken again. Without
   * them another hub could start on the same data.
   */
  onLocksLost(handler: (restored: boolean) => void): void;
  /** The lock holder's process id, for diagnostics. */
  holderPid(): number | undefined;
}

/** The locks of one hub, taken again by a new holder when theirs dies. */
class HubLocks {
  private holder = new LockHolder();
  private handler: (restored: boolean) => void = () => undefined;
  private files: string[] = [];

  constructor(private readonly input: HubDataInput) {}

  async take(): Promise<string> {
    const { paths, legacy, secretFileGuard, waitMs } = this.input;
    await acquireRunLock(this.holder, paths.db, secretFileGuard, waitMs);
    await migrateDataIfNeeded(paths, legacy, secretFileGuard);
    initSecretBox(paths.masterKey, secretFileGuard);
    const previous = await ensureCurrentGeneration({ ...this.input, dbPath: paths.db, holder: this.holder });
    this.files = previous.map((held) => held.file);
    this.watch();
    return generationDbPath(paths.db, CURRENT_GENERATION);
  }

  onLost(handler: (restored: boolean) => void): void {
    this.handler = handler;
  }

  pid(): number | undefined {
    return this.holder.pid;
  }

  release(): Promise<void> {
    return this.holder.stop();
  }

  private watch(): void {
    this.holder.onLost(() => {
      this.retake().then(
        () => this.handler(true),
        (err: unknown) => {
          console.error(`[db] Could not take the database locks again: ${(err as Error).message}`);
          this.handler(false);
        },
      );
    });
  }

  private async retake(): Promise<void> {
    const { paths, secretFileGuard, waitMs } = this.input;
    this.holder = new LockHolder();
    await acquireRunLock(this.holder, paths.db, secretFileGuard, waitMs);
    for (const file of this.files) await this.holder.hold(file, waitMs);
    this.watch();
  }
}

/**
 * From the resolved data paths to the database file to open, in this order: take the run lock, bring in data from the old
 * location, pick the generation (building it when needed). Every command that changes a database goes through here.
 */
export async function openHubData(input: HubDataInput): Promise<HubData> {
  const locks = new HubLocks(input);
  try {
    const dbPath = await locks.take();
    return { dbPath, release: () => locks.release(), onLocksLost: (handler) => locks.onLost(handler), holderPid: () => locks.pid() };
  } catch (err) {
    await locks.release();
    throw err;
  }
}
