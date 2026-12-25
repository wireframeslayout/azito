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
}

export type Created = { session: ChatSession } | { refusal: SessionRefusal };

export async function createSession(input: NewSession): Promise<Created> {
  const { status, body } = await callApiWithStatus('POST /api/sessions', { body: input });
  return status === 201 ? { session: body as ChatSession } : { refusal: refusalOf(body) ?? { error: `HTTP ${status}` } };
}

/** The person's answer to "do you trust this folder?" for the folder the refusal showed. */
export async function trustFolder(projectId: number, serverName: string, path: string): Promise<SessionRefusal | null> {
  const { status, body } = await callApiWithStatus('POST /api/sessions/trust', { body: { projectId, serverName, path } });
  return status === 200 ? null : refusalOf(body) ?? { error: `HTTP ${status}` };
}

/** The message written on the start screen. Its ID is kept by the caller, so a lost answer is not a second message. */
export async function sendFirstMessage(sessionId: number, id: string, text: string): Promise<SessionRefusal | null> {
  try {
    const { status, body } = await callApiWithStatus('POST /api/sessions/:id/turns', { params: { id: String(sessionId) }, body: { id, text } });
    return status === 202 ? null : refusalOf(body) ?? { error: `HTTP ${status}` };
  } catch (err) {
    return { error: err instanceof Error ? err.message : String(err) };
  }
}
