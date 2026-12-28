// A `CronCreate` made where the chat did not see it (a CLI) comes back with a resume, and only the record says so.
import type { ConversationSource, ReadSessionResult } from '../transcripts/sources/TranscriptSource';

const madeASchedule = (read: ReadSessionResult): boolean => (
  read.entries.some((entry) => entry.blocks.some((block) => block.kind === 'tool_use' && block.name === 'CronCreate'))
);

/**
 * Whether the record of a conversation from `from` (a byte offset; 0 for all of it) on may have made a schedule: true also
 * when it cannot be read to its end, and then `warn` says why. It does not look at what was deleted since.
 */
export async function mayHaveSchedules(
  source: Pick<ConversationSource, 'readSession'>, conversationId: string, from: number, warn: (reason: string) => void,
): Promise<boolean> {
  const unreadable = (reason: string): true => {
    warn(reason);
    return true;
  };
  try {
    // Where the record ends now: what is written after this is not waited for.
    const end = (await source.readSession(conversationId))?.nextOffset;
    if (end === undefined) return unreadable('the record was not found');
    if (from > end) return unreadable('the record is shorter than it was');
    for (let offset = from; offset < end;) {
      const read = await source.readSession(conversationId, offset);
      if (!read) return unreadable('the record was not found');
      if (madeASchedule(read)) return true;
      // A reader that cannot get past a line (an older agent's, at one longer than a read).
      if (read.nextOffset <= offset) return unreadable(`the record cannot be read past byte ${offset}`);
      offset = read.nextOffset;
    }
    return false;
  } catch (err) {
    return unreadable(err instanceof Error ? err.message : String(err));
  }
}
