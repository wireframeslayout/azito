import type { CommandState, SessionTurn } from '../sessions/Session';
import type { CarryOutcome } from './MessageDispatcher';

/**
 * What became of a notice that was handed to a chat, from its turn and command. The chat's carrier and the terminal's
 * (the chat may have been opened in the CLI since) read it the same way, so that a notice is never handed over twice.
 */
export function chatNoticeOutcome(turn: SessionTurn, commandState: CommandState | null): CarryOutcome {
  if (turn.state === 'failed') return { outcome: 'failed', reason: turn.reason ?? 'failed' };
  // A broken turn whose outcome is unknown, or one that never started, is not one claude was seen to take.
  if (turn.state === 'broken') {
    if ((turn.reason ?? '').startsWith('delivery_unknown')) return { outcome: 'failed', reason: turn.reason ?? 'delivery_unknown' };
    if (turn.startedAt === null) return { outcome: 'failed', reason: turn.reason ?? 'broken' };
    return { outcome: 'delivered' };
  }
  // The turn alone does not tell a message queued behind a turn from one claude has: the command does.
  if (commandState === 'received' || turn.state !== 'accepted') return { outcome: 'delivered' };
  return { outcome: 'later', reason: 'not_delivered_yet' };
}
