import { threadNoteWriteSchema } from '@azito/contract';
import type { NotificationBus } from '../../notifications/NotificationBus';
import { ThreadNoteError, type ThreadNote, type ThreadNoteVersion, type ThreadNoteVersionSummary, type ThreadNoteWrite, type ThreadNoteWriter } from './ThreadNote';
import type { SqliteThreadNoteRepository } from './SqliteThreadNoteRepository';

export class ThreadNoteService {
  constructor(private readonly notes: SqliteThreadNoteRepository, private readonly notificationBus: NotificationBus) {}

  find(threadId: number): ThreadNote {
    return this.notes.find(threadId);
  }

  listVersions(threadId: number): ThreadNoteVersionSummary[] {
    return this.notes.listVersions(threadId);
  }

  findVersion(threadId: number, version: number): ThreadNoteVersion {
    return this.notes.findVersion(threadId, version);
  }

  write(threadId: number, input: ThreadNoteWrite, by: ThreadNoteWriter): ThreadNote {
    const validated = threadNoteWriteSchema.safeParse(input);
    if (!validated.success) throw new ThreadNoteError('invalid_note');

    const before = this.notes.find(threadId);
    const after = this.notes.write(threadId, validated.data, by);
    if (after.version > before.version) {
      this.notificationBus.emit({ type: 'thread-note:updated', payload: { threadId, version: after.version } });
    }
    return after;
  }
}
