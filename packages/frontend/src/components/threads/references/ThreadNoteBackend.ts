import type { RouteResponse } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import type { FilesBackend, FileReadResult } from '../../files/backend/FilesBackend';
import { toLF } from '../../../utils/lineEndings';
import { noteErrorCodeOf, type NoteErrorCode } from './noteErrors';

export type ThreadNote = RouteResponse<'GET /api/threads/:id/note'>;

/** The one "file" this backend has. */
export const NOTE_PATH = 'note';

type ThreadNoteBackend = Pick<FilesBackend, 'source' | 'read' | 'save'>;

/** A note is written with LF, whatever it came with. */
export const asText = (note: ThreadNote): Extract<FileReadResult, { kind: 'text' }> => ({ kind: 'text', content: toLF(note.body), language: 'markdown', version: String(note.version) });

/**
 * The note of one thread, as the text document editor reads and writes it. The thread is fixed when this is made: what was
 * written for one thread cannot be sent to another.
 */
export function createThreadNoteBackend(threadId: number, describe: (code: NoteErrorCode) => string, onRefused: (code: NoteErrorCode) => void): ThreadNoteBackend {
  const params = { id: String(threadId) };
  /** The version the last conflict showed: a forced save replaces that one and no other. */
  let shown: number | null = null;

  const refuse = (code: NoteErrorCode): never => {
    onRefused(code);
    throw new Error(describe(code));
  };
  const answered = <T>(call: Promise<T>): Promise<T> => call.catch(() => refuse('network'));

  return {
    source: `thread-note:${threadId}`,
    async read() {
      const result = await answered(callApiWithStatus('GET /api/threads/:id/note', { params }));
      if (result.status !== 200) return refuse(noteErrorCodeOf(result.status, result.body));
      return asText(result.body as ThreadNote);
    },
    async save(_path, content, version, force) {
      if (force && shown === null) throw new Error('A forced save without a shown conflict');
      const baseVersion = force ? shown! : Number(version);
      const result = await answered(callApiWithStatus('PUT /api/threads/:id/note', { params, body: { body: content, baseVersion } }));
      if (result.status === 200) {
        shown = null;
        return { kind: 'saved', version: String((result.body as ThreadNote).version) };
      }
      const changed = result.status === 409 ? (result.body as { code?: string; note?: ThreadNote }) : null;
      if (changed?.code !== 'note_changed' || !changed.note) return refuse(noteErrorCodeOf(result.status, result.body));
      shown = changed.note.version;
      return { kind: 'conflict', latest: asText(changed.note) };
    },
  };
}
