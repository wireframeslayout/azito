import { parsePage, serializePage } from './pageFormat';
import { mergePage } from './pageMerge';

/**
 * What a person has seen after they changed a page from `current` to `result`. Without automatic updates waiting, that is
 * the result. With some waiting, only the person's own change is added to what they had seen: the rest stays unseen.
 */
export function seenAfterPersonChange(seen: string | null, current: string | null, result: string, hasUnseenUpdates: boolean): string {
  if (!hasUnseenUpdates || seen === null || current === null) return result;
  return serializePage(mergePage(parsePage(current), parsePage(seen), parsePage(result), true)!);
}
