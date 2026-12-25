import path from 'path';
import { SessionError, type Session } from './Session';

/** A conversation is its ID and its folder. */
export function conversationKey(harnessSessionId: string, configDir: string | null): string {
  return JSON.stringify([harnessSessionId, configDir]);
}

/**
 * Whether a start resumes the conversation or creates it. One that is known to have been written and has no file now is
 * not silently made anew under the same ID (the file was moved or deleted, or another configuration folder is meant).
 */
export function resumesConversation(session: Session, fileExists: boolean): boolean {
  if (fileExists) return true;
  if (!session.seenConversations.includes(conversationKey(session.harnessSessionId, session.configDir))) return false;
  throw new SessionError(409, 'conversation_missing', `The conversation's file was not found in ${session.configDir ?? 'the Claude configuration folder'}: it was not started as a new one`);
}

/** A folder a CLI reported, written as the row writes it when it is the same folder (null stands for the default one). */
export function asRecorded(session: Session, reported: string, defaultConfigDir: string): string | null {
  return path.resolve(reported) === path.resolve(session.configDir ?? defaultConfigDir) ? session.configDir : reported;
}
