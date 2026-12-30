import { ThreadError } from '../threads/Thread';
import type { ConversationPlace, ThreadConversations } from '../threads/ThreadConversations';
import { SessionError } from './Session';

/** `ThreadConversations.add`, its refusals answered as the chat's. */
export function addToThread<T extends { id: number }>(
  threads: Pick<ThreadConversations, 'add'>, place: ConversationPlace, insert: (threadId: number) => T,
): T {
  try {
    return threads.add(place, insert);
  } catch (err) {
    if (!(err instanceof ThreadError)) throw err;
    if (err.code === 'project_mismatch' || err.code === 'thread_not_found') {
      throw new SessionError(400, 'task_of_another_project', 'The task does not belong to this project');
    }
    if (err.code === 'project_closing') throw new SessionError(409, 'project_closing', err.message);
    if (err.code === 'thread_archived') throw new SessionError(409, 'thread_archived', err.message);
    throw err;
  }
}
