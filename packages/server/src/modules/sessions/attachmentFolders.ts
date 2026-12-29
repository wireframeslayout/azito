import { sessionAttachmentFolderName, windowAttachmentFolderName } from '../windows/windowAttachmentPath';
import type { SqliteSessionRepository } from './SqliteSessionRepository';

/**
 * Which attachment folders a conversation may read: its own, those of the windows it has been open in, and the same of
 * the conversations it was forked from (what it took over was attached there). Decided by the hub from its records; the
 * machine that reads is only told the names.
 */
export class AttachmentFolders {
  constructor(private readonly sessions: Pick<SqliteSessionRepository, 'find' | 'windowsOf' | 'sessionsOfWindow'>) {}

  ofSession(sessionId: number): string[] {
    const folders = new Set<string>();
    this.addSession(sessionId, folders);
    return [...folders];
  }

  /** The chat of a terminal window: the window's own, and those of the conversations that were open in it. */
  ofWindow(windowId: number): string[] {
    const folders = new Set<string>([windowAttachmentFolderName(windowId)]);
    for (const sessionId of this.sessions.sessionsOfWindow(windowId)) this.addSession(sessionId, folders);
    return [...folders];
  }

  private addSession(sessionId: number, folders: Set<string>): void {
    let session = this.sessions.find(sessionId);
    while (session && !folders.has(sessionAttachmentFolderName(session.id))) {
      folders.add(sessionAttachmentFolderName(session.id));
      for (const windowId of this.sessions.windowsOf(session.id)) folders.add(windowAttachmentFolderName(windowId));
      session = session.forkedFromSessionId === null ? null : this.sessions.find(session.forkedFromSessionId);
    }
  }
}
