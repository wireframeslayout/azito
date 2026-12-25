import type { SqliteDatabase } from '../../../shared/db/Database';
import { confirmRecord, readRecord, setUpdateRun, type GenerationRecord } from '../../../shared/db/generation/record';
import { confirmedByUpdate, incomingUpdate, operatorConfirmRefusal, type UpdateEvidence } from './updateEvidence';

export type BlockedReason = 'upgrade_unconfirmed' | 'rollback_in_progress' | 'locks_lost';

export interface GenerationStatus {
  blocked: BlockedReason | null;
  confirmed: boolean;
  confirmedBy: string | null;
}

export interface ConfirmationGateDeps {
  db: SqliteDatabase;
  appVersion: string | null;
  evidence: UpdateEvidence;
  rollbackInProgress: () => boolean;
  /** The rollback is between stopping the hub and having switched the version. */
  rollbackStoppingHub: () => boolean;
  pollMs?: number;
}

const POLL_MS = 3000;

/**
 * Holds back what would touch running work until the upgrade is confirmed: startup recovery and new runs. The state is the
 * database's record, so a confirmation made by `azito db confirm` is seen too.
 */
export class ConfirmationGate {
  private timer: ReturnType<typeof setInterval> | undefined;
  private waiting: Array<() => void> = [];
  private checking = false;
  private lostLocks = false;

  constructor(private readonly deps: ConfirmationGateDeps) {}

  /** A database without a record was not upgraded by generations: nothing is waiting for it. */
  private record(): GenerationRecord | null {
    return readRecord(this.deps.db);
  }

  private isPending(): boolean {
    const record = this.record();
    return record !== null && record.confirmedAt === null;
  }

  /** The database locks are gone (`false`): nothing new runs until they are proved good again (`true`). */
  locksHeld(held: boolean): void {
    this.lostLocks = !held;
    if (held && this.blockedReason() === null) this.release();
  }

  /** Why a person's typing into an attached terminal is refused right now: only while a rollback stops and switches the hub. */
  terminalRefusal(): string | null {
    return this.deps.rollbackStoppingHub() ? '前の版に戻す処理中のため、入力できません / Rolling back: input is refused' : null;
  }

  blockedReason(): BlockedReason | null {
    if (this.lostLocks) return 'locks_lost';
    if (this.deps.rollbackInProgress()) return 'rollback_in_progress';
    return this.isPending() ? 'upgrade_unconfirmed' : null;
  }

  status(): GenerationStatus {
    const record = this.record();
    return { blocked: this.blockedReason(), confirmed: record === null || record.confirmedAt !== null, confirmedBy: record?.confirmedBy ?? null };
  }

  /** Runs `work` once, now or when nothing holds it back any more (confirmed, and no rollback under way). */
  onConfirmed(work: () => void): void {
    if (this.blockedReason() === null) {
      work();
      return;
    }
    this.waiting.push(work);
  }

  start(): void {
    if (this.blockedReason() === null) return;
    const incoming = incomingUpdate(this.deps.evidence.updateState(), this.deps.appVersion);
    if (incoming) setUpdateRun(this.deps.db, incoming);
    this.timer = setInterval(() => {
      this.check().catch((err: unknown) => console.warn(`[db] Could not check the upgrade: ${(err as Error).message}`));
    }, this.deps.pollMs ?? POLL_MS);
    this.timer.unref();
  }

  stop(): void {
    clearInterval(this.timer);
    this.timer = undefined;
  }

  async check(): Promise<void> {
    if (this.checking) return;
    this.checking = true;
    try {
      const record = this.record();
      if (record?.confirmedAt === null && (await confirmedByUpdate(record, this.deps.appVersion, this.deps.evidence))) {
        confirmRecord(this.deps.db, 'update');
      }
      if (this.blockedReason() === null) this.release();
    } finally {
      this.checking = false;
    }
  }

  /** The operator says to use this version. Returns why not, or null when done. */
  async confirmByOperator(): Promise<string | null> {
    if (!this.isPending()) return null;
    const refusal = await operatorConfirmRefusal(this.deps.evidence);
    if (refusal) return refusal;
    confirmRecord(this.deps.db, 'operator');
    if (this.blockedReason() === null) this.release();
    return null;
  }

  private release(): void {
    this.stop();
    for (const work of this.waiting.splice(0)) work();
  }
}
