import { SessionError, type Session } from './Session';

/**
 * Whether a start resumes the conversation or creates it. One that is known to have been written and has no file now is
 * not silently made anew under the same ID (the file was moved or deleted, or another configuration folder is meant).
 */
export function resumesConversation(session: Session, fileExists: boolean): boolean {
  if (fileExists) return true;
  if (session.seenConversation !== session.harnessSessionId) return false;
  throw new SessionError(409, 'conversation_missing', `The conversation's file was not found in ${session.configDir ?? 'the Claude configuration folder'}: it was not started as a new one`);
}
