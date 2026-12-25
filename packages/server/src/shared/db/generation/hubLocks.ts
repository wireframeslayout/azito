import { initSecretBox } from '../../crypto/SecretBox';
import type { DataPaths, LegacyPaths } from '../../dataDir';
import { migrateDataIfNeeded } from '../../dataMigration';
import { closePrevious, ensureCurrentGeneration, holdPreviousGenerations, withCurrentDatabase, type GenerationInput } from './currentGeneration';
import { LockHolder } from './lockHolder';
import { readRecord } from './record';
import { acquireRunLock } from './runLock';

export interface HubDataInput extends Omit<GenerationInput, 'dbPath' | 'holder'> {
  paths: DataPaths;
  legacy: LegacyPaths;
}

/** How often a start begins again because its lock holder died. */
const START_ATTEMPTS = 3;

/**
 * The locks of one hub: the run lock and every older generation. The holder process is watched from the moment it exists,
 * and that the locks are gone is remembered until they are proved good again.
 */
export class HubLocks {
  private holder!: LockHolder;
  private files: string[] = [];
  private protectedNow = false;
  private handler: (held: boolean) => void = () => undefined;

  constructor(private readonly input: HubDataInput) {}

  /** A start whose holder died is begun again from the comparison: an older hub may have run in between. */
  async take(): Promise<void> {
    for (let attempt = 1; ; attempt++) {
      this.newHolder();
      try {
        await this.takeOnce();
        return;
      } catch (err) {
        const died = this.holder.died;
        await this.holder.stop();
        if (!died || attempt >= START_ATTEMPTS) throw err;
        console.warn('[db] The database lock holder ended during the start: starting over');
      }
    }
  }

  /** Told `false` the moment the locks are gone, `true` when they are held again over unchanged data; at once when gone already. */
  onChange(handler: (held: boolean) => void): void {
    this.handler = handler;
    if (!this.protectedNow) handler(false);
  }

  verify(): Promise<void> {
    return this.holder.verifyHeld(this.files);
  }

  pid(): number | undefined {
    return this.holder.pid;
  }

  release(): Promise<void> {
    return this.holder.stop();
  }

  private newHolder(): void {
    const holder = new LockHolder();
    this.holder = holder;
    holder.onLost(() => this.lost(holder));
  }

  private async takeOnce(): Promise<void> {
    const { paths, legacy, secretFileGuard, waitMs } = this.input;
    const runLock = await acquireRunLock(this.holder, paths.db, secretFileGuard, waitMs);
    await migrateDataIfNeeded(paths, legacy, secretFileGuard);
    initSecretBox(paths.masterKey, secretFileGuard);
    const previous = await ensureCurrentGeneration({ ...this.input, dbPath: paths.db, holder: this.holder });
    this.files = [runLock.file, ...previous.map((held) => held.file)];
    await this.holder.verifyHeld(this.files);
    this.protectedNow = true;
  }

  /** While the hub runs. During a start, `take` notices by itself. */
  private lost(holder: LockHolder): void {
    if (holder !== this.holder || !this.protectedNow) return;
    this.protectedNow = false;
    this.handler(false);
    this.retake().catch((err: unknown) => {
      console.error(`[db] The database locks are not taken back: ${(err as Error).message}. Restart the hub`);
    });
  }

  private async retake(): Promise<void> {
    const { paths, secretFileGuard, waitMs } = this.input;
    this.newHolder();
    const holder = this.holder;
    await acquireRunLock(holder, paths.db, secretFileGuard, waitMs);
    const input = { ...this.input, dbPath: paths.db, holder };
    const previous = await holdPreviousGenerations(input, withCurrentDatabase(paths.db, readRecord));
    if (previous.some((p) => p.changed)) {
      await closePrevious(previous);
      throw new Error('an older version changed its database while the locks were gone');
    }
    await holder.verifyHeld(this.files);
    this.protectedNow = true;
    this.handler(true);
  }
}
