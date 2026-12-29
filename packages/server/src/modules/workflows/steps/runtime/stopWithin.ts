import type { StepConversations } from './StepConversations';

/** Stops a conversation, and gives up on it after `ms`: nothing that follows may wait for it for ever. */
export async function stopWithin(conversations: StepConversations, sessionId: number, ms: number): Promise<void> {
  let timer: NodeJS.Timeout | undefined;
  const late = new Promise<never>((_, reject) => {
    timer = setTimeout(() => reject(new Error('stop_timeout: the conversation did not stop in time')), ms);
  });
  try {
    await Promise.race([conversations.stop(sessionId), late]);
  } finally {
    clearTimeout(timer);
  }
}
