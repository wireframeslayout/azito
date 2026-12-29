import { callApiWithStatus } from '../../api/contractClient';
import { refusalOf, type SessionRefusal } from './sessionErrors';
import type { ThreadDetail } from '../threads/threadTypes';
import type { ChatSession, SessionDetail } from './sessionTypes';

export interface NewSession {
  projectId: number;
  serverName: string;
  cwd?: string;
  model?: string;
  effort?: ChatSession['effort'] & string;
  permissionMode: ChatSession['permissionMode'];
  /** The hub makes one conversation for it, however often it is sent. */
  requestId: string;
}

export type Created = { session: ChatSession } | { refusal: SessionRefusal };

const createdOf = ({ status, body }: { status: number; body: unknown }): Created =>
  (status === 201 ? { session: body as ChatSession } : { refusal: refusalOf(body) ?? { error: `HTTP ${status}` } });

export async function createSession(input: NewSession): Promise<Created> {
  return createdOf(await callApiWithStatus('POST /api/sessions', { body: input }));
}

/** A conversation made in a thread. */
export async function createThreadConversation(threadId: number, input: NewSession): Promise<Created> {
  return createdOf(await callApiWithStatus('POST /api/threads/:id/conversations', { params: { id: String(threadId) }, body: input }));
}

/**
 * A thread made along with its first conversation; `projectId` null: a thread across projects. `unread`: both are made, but
 * the conversation could not be read. The same `requestId` sent again gets the same ones.
 */
export async function createThread(projectId: number | null, conversation: NewSession): Promise<Created | { unread: true }> {
  const { status, body } = await callApiWithStatus('POST /api/threads', { body: { projectId, conversation } });
  if (status !== 201) return { refusal: refusalOf(body) ?? { error: `HTTP ${status}` } };
  const { mainSessionId } = body as ThreadDetail;
  try {
    const read = await callApiWithStatus('GET /api/sessions/:id', { params: { id: String(mainSessionId) } });
    return read.status === 200 ? { session: (read.body as SessionDetail).session } : { unread: true };
  } catch {
    return { unread: true };
  }
}

/** The person's answer to "do you trust this folder?" for the folder the refusal showed. */
export async function trustFolder(projectId: number, serverName: string, path: string): Promise<SessionRefusal | null> {
  const { status, body } = await callApiWithStatus('POST /api/sessions/trust', { body: { projectId, serverName, path } });
  return status === 200 ? null : refusalOf(body) ?? { error: `HTTP ${status}` };
}
