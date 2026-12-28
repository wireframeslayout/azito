import { SessionError } from '../sessions/Session';
import type { SessionService } from '../sessions/SessionService';
import { noticeText, type ConversationMessage } from './ConversationMessage';
import type { Conversations } from './Conversations';
import type { CarryOutcome, NoticeCarrier } from './MessageDispatcher';

export interface ChatNoticeCarrierDeps {
  conversations: Conversations;
  sessions(): Pick<SessionService, 'send' | 'turnOfCommand' | 'commandState'>;
  /** Only IDs and numbers reach the log. */
  warn(message: string): void;
}

/** Delivers a notice to a chat through `SessionService.send` (the same path a user's message takes, marked `notice`). */
export class ChatNoticeCarrier implements NoticeCarrier {
  constructor(private readonly deps: ChatNoticeCarrierDeps) {}

  async carry(message: ConversationMessage): Promise<CarryOutcome> {
    const target = this.deps.conversations.resolveNumber(message.toNumber);
    if (!target) return { outcome: 'failed', reason: 'conversation_not_found' };
    if (target.kind === 'window') return { outcome: 'later', reason: 'terminal_not_supported' };
    if (target.archivedAt !== null) return { outcome: 'failed', reason: 'archived' };
    if (!this.deps.conversations.isEnabled(target)) return { outcome: 'failed', reason: 'messaging_off' };
    const sender = this.deps.conversations.resolveNumber(message.fromNumber);
    if (sender && !this.deps.conversations.isEnabled(sender)) return { outcome: 'failed', reason: 'messaging_off' };
    const text = noticeText(message.fromNumber, message.id);
    try {
      const result = await this.deps.sessions().send(target.id, { id: message.noticeId, text, kind: 'notice' });
      const turn = this.deps.sessions().turnOfCommand(message.noticeId) ?? result.turn;
      if (turn.state === 'failed') return { outcome: 'failed', reason: turn.reason ?? 'failed' };
      // A broken turn whose outcome is unknown, or one that never started, is not one claude was seen to take.
      if (turn.state === 'broken') {
        if ((turn.reason ?? '').startsWith('delivery_unknown')) {
          return { outcome: 'failed', reason: turn.reason ?? 'delivery_unknown' };
        }
        if (turn.startedAt === null) return { outcome: 'failed', reason: turn.reason ?? 'broken' };
        return { outcome: 'delivered' };
      }
      // The turn alone does not tell a message queued behind a turn from one claude has: the command does.
      const commandState = this.deps.sessions().commandState(message.noticeId);
      if (commandState === 'received' || turn.state !== 'accepted') return { outcome: 'delivered' };
      return { outcome: 'later', reason: 'not_delivered_yet' };
    } catch (err) {
      if (!(err instanceof SessionError)) {
        const reason = typeof (err as { code?: unknown }).code === 'string' ? (err as { code: string }).code : 'error';
        this.deps.warn(`[messages] notice for message ${message.id} to W-${message.toNumber} not sent now: ${reason}`);
        return { outcome: 'later', reason };
      }
      if (err.code === 'archived' || err.code === 'session_not_found') {
        return { outcome: 'failed', reason: err.code === 'archived' ? 'archived' : 'conversation_not_found' };
      }
      return { outcome: 'later', reason: err.code };
    }
  }
}

