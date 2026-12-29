import type { ThreadConversationCloser } from '../../threads/ThreadArchiveService';

/** For tests of threads that have no conversation. */
export const NO_CONVERSATIONS: ThreadConversationCloser = { assertIdle: () => {}, close: async () => {}, reopened: () => {} };
