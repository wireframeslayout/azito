import type { BlockedReason } from './ConfirmationGate';

export const BLOCKED_MESSAGES: Record<BlockedReason, string> = {
  // Not `azito db confirm`: the installed command is the earlier version's until this one is confirmed, and does not have it.
  upgrade_unconfirmed: 'この版の確認中のため、実行できません。ハブの画面で「この版を使う」を押してください / Not confirmed yet: press "Use this version" on the hub\'s screen',
  rollback_in_progress: '前の版に戻す処理が終わっていません（続ける: azito rollback --yes、やめる: azito db confirm） / A rollback is unfinished: `azito rollback --yes` finishes it, `azito db confirm` drops it',
  locks_lost: 'データベースの保護が外れたため、実行を停止中です。ハブを再起動してください / The database locks were lost: restart the hub',
};

/** Something tried to start or type into an agent while the gate is closed. */
export class ExecutionBlockedError extends Error {
  constructor(readonly reason: BlockedReason) {
    super(BLOCKED_MESSAGES[reason]);
    this.name = 'ExecutionBlockedError';
  }
}
