export type ThreadNoteWriter = { kind: 'operator'; id: null } | { kind: 'session'; id: number };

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

export interface ThreadNoteWrite {
  body: string;
  baseVersion: number;
}

export type ThreadNoteErrorCode = 'note_changed' | 'note_version_not_found';

export class ThreadNoteError extends Error {
  constructor(readonly code: ThreadNoteErrorCode, readonly note?: ThreadNote) {
    super(code);
    this.name = 'ThreadNoteError';
  }
}

