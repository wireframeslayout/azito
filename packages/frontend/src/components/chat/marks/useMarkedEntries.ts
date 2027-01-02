import { useMemo } from 'react';
import type { ThreadMarks } from '@azito/contract';
import type { TranscriptEntry } from '../../transcript/transcriptTypes';
import { placeMarks, positionsOf, type MarkPosition } from './placeMarks';

/**
 * `entries` with the rows of what this conversation made. The same array while no row comes, goes or moves: marks read
 * again, or one of them answered, does not redraw the log.
 */
export function useMarkedEntries(
  entries: TranscriptEntry[],
  marks: ThreadMarks | null,
  sessionId: number,
  { closed, running }: { closed: boolean; running: boolean },
): TranscriptEntry[] {
  const positions = JSON.stringify(marks ? positionsOf(marks, sessionId) : []);
  return useMemo(
    () => placeMarks(entries, JSON.parse(positions) as MarkPosition[], { closed, running }),
    [entries, positions, closed, running],
  );
}
