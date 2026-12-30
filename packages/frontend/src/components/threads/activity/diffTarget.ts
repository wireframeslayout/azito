import type { ChangePlace } from '@azito/contract';

/** The base the diff tab is to compare with; null when it would not show what was counted. */
export function diffTargetOf(place: ChangePlace): { baseBranch?: string } | null {
  if (place.problem !== null) return null;
  if (place.counted === 'uncommitted') return {};
  // The diff against a base leaves out the files git does not track yet.
  if (place.counted === 'base' && place.baseBranch !== null && place.untracked === 0) return { baseBranch: place.baseBranch };
  return null;
}
