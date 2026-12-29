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

/** The person's answer to "do you trust this folder?" for the folder the refusal showed. */
export async function trustFolder(projectId: number, serverName: string, path: string): Promise<SessionRefusal | null> {
  const { status, body } = await callApiWithStatus('POST /api/sessions/trust', { body: { projectId, serverName, path } });
  return status === 200 ? null : refusalOf(body) ?? { error: `HTTP ${status}` };
}
