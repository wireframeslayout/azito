import type { ConversationMessage } from './ConversationMessage';
import type { Conversations } from './Conversations';
import type { CarryContext, CarryOutcome, NoticeCarrier } from './MessageDispatcher';

export interface NoticeRouterDeps {
  conversations: Conversations;
  chat: NoticeCarrier;
  terminal: NoticeCarrier;
  /** Whether the window's conversation is being moved into a chat now. */
  isMoving(windowId: number): boolean;
}

/**
 * Sends each notice to the carrier that can deliver it: a terminal window, or a chat opened in the CLI (owned by its
 * window), goes to the terminal carrier; every other chat goes to the chat carrier. A number that resolves to nothing
 * goes to the chat carrier, which answers `conversation_not_found`. Nothing is handed over while the window's conversation
 * is being moved: the `claude` about to be ended would take a notice that the chat never acts on.
 */
export class NoticeRouter implements NoticeCarrier {
  constructor(private readonly deps: NoticeRouterDeps) {}

  carry(message: ConversationMessage, context?: CarryContext): Promise<CarryOutcome> {
    const target = this.deps.conversations.resolveNumber(message.toNumber);
    const windowId = target === null ? null : target.kind === 'window' ? target.id : target.windowId;
    if (windowId !== null && this.deps.isMoving(windowId)) return Promise.resolve({ outcome: 'later', reason: 'conversation_moving' });
    const toTerminal = target !== null && (target.kind === 'window' || target.windowId !== null);
    return (toTerminal ? this.deps.terminal : this.deps.chat).carry(message, context);
  }
}
