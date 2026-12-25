import type { IConversationGate } from '../ConversationGate';

/** A ledger with no conversation in it. */
export const NO_CONVERSATIONS: IConversationGate = { assert: () => {}, launching: (_target, run) => run(null), exclusiveForWindow: (_windowId, run) => run(), windowStopped: () => {} };
