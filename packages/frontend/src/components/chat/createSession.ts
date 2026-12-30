import type { RouteBody, RouteResponse } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { refusalOf, type SessionRefusal } from './sessionErrors';
import type { ChatSession } from './sessionTypes';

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

/** What is needed to go on with a conversation that was made. */
export type MadeConversation = Pick<ChatSession, 'id' | 'taskId' | 'title'>;

export type Created = { session: MadeConversation } | { refusal: SessionRefusal };
type ThreadIssueReference = NonNullable<RouteBody<'POST /api/threads'>['issueReference']>;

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
 * A thread made along with its first conversation; `projectId` null: a thread across projects. The answer says all that is
 * needed, so nothing that was made is left unknown by a second request. The same `requestId` sent again gets the same ones.
 */
export async function createThread(projectId: number | null, conversation: NewSession, options?: { title?: string; issueReference?: ThreadIssueReference }): Promise<Created> {
  const { status, body } = await callApiWithStatus('POST /api/threads', { body: { projectId, conversation, ...options } });
  if (status !== 201) return { refusal: refusalOf(body) ?? { error: `HTTP ${status}` } };
  const thread = body as RouteResponse<'POST /api/threads'>;
  // Not null: a conversation was asked for. Another one may have been made the thread's first since.
  return { session: { id: thread.conversationId!, taskId: thread.id, title: thread.title || null } };
}

/** The person's answer to "do you trust this folder?" for the folder the refusal showed. */
export async function trustFolder(projectId: number, serverName: string, path: string): Promise<SessionRefusal | null> {
  const { status, body } = await callApiWithStatus('POST /api/sessions/trust', { body: { projectId, serverName, path } });
  return status === 200 ? null : refusalOf(body) ?? { error: `HTTP ${status}` };
}
