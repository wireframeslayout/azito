import path from 'path';
import { SessionError, type ForkSource, type Session } from './Session';

/** How one start of `claude` gets its conversation. `fork`: as a copy of `from`, up to and including the record `at`. */
export type StartMode =
  | { kind: 'create' }
  | { kind: 'resume' }
  | { kind: 'fork'; from: string; at: string };

/** What the current conversation of the row was forked from, or is still to be; null when it was not forked. */
export function forkOf(session: Session): ForkSource | null {
  return session.forkSource?.target === session.harnessSessionId ? session.forkSource : null;
}

/** A file under the row's own ID is always gone on with, so that a fork is never made a second time. */
export function startModeOf(session: Session, fileExists: boolean): StartMode {
  if (resumesConversation(session, fileExists)) return { kind: 'resume' };
  const fork = forkOf(session);
  return fork ? { kind: 'fork', from: fork.harnessSessionId, at: fork.entryUuid } : { kind: 'create' };
}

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
export function asRecorded(session: Pick<Session, 'configDir'>, reported: string, defaultConfigDir: string): string | null {
  return path.resolve(reported) === path.resolve(session.configDir ?? defaultConfigDir) ? session.configDir : reported;
}
