export type ThreadNoteWriter = { kind: 'operator' } | { kind: 'session'; sessionId: number };

export interface ThreadNote {
  threadId: number;
  body: string;
  version: number;
  updatedBy: ThreadNoteWriter | null;
  updatedAt: string | null;
}

export interface ThreadNoteVersion extends Omit<ThreadNote, 'threadId' | 'updatedAt'> {
  threadId: number;
  updatedAt: string;
}

export type ThreadNoteVersionSummary = Omit<ThreadNoteVersion, 'body'>;

export interface ThreadNoteWrite {
  body: string;
  baseVersion: number;
}

export type ThreadNoteErrorCode = 'invalid_note' | 'note_changed' | 'note_version_not_found';

export class ThreadNoteError extends Error {
  constructor(readonly code: ThreadNoteErrorCode, readonly note?: ThreadNote) {
    super(code);
    this.name = 'ThreadNoteError';
  }
}
