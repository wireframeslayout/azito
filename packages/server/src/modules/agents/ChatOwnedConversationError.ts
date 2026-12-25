/** A terminal was about to resume a conversation the chat holds: two writers would fork it. */
export class ChatOwnedConversationError extends Error {
  constructor(readonly conversationId: string) {
    super('This conversation is held by a chat: open it in a CLI window from the chat');
    this.name = 'ChatOwnedConversationError';
  }
}
