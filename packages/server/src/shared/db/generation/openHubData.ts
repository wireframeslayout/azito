import { CURRENT_GENERATION, generationDbPath } from './generations';
import { HubLocks, type HubDataInput } from './hubLocks';

export type { HubDataInput };

export interface HubData {
  /** The database to open. */
  dbPath: string;
  /** Lets go of the run lock and the older generations. The hub never calls it: they go when it ends. */
  release(): Promise<void>;
  /**
   * Told `false` the moment the locks are gone (at once when they already are): another hub could start on the same data.
   * `true` follows only when they are held again and no older database changed meanwhile.
   */
  onLocksChange(handler: (held: boolean) => void): void;
  /** Fails unless every lock is held right now. */
  verifyLocks(): Promise<void>;
  /** The lock holder's process id, for diagnostics. */
  holderPid(): number | undefined;
}

/**
 * From the resolved data paths to the database file to open, in this order: take the run lock, bring in data from the old
 * location, pick the generation (building it when needed). Every command that changes a database goes through here.
 */
export async function openHubData(input: HubDataInput): Promise<HubData> {
  const locks = new HubLocks(input);
  await locks.take();
  return {
    dbPath: generationDbPath(input.paths.db, CURRENT_GENERATION),
    release: () => locks.release(),
    onLocksChange: (handler) => locks.onChange(handler),
    verifyLocks: () => locks.verify(),
    holderPid: () => locks.pid(),
  };
}
