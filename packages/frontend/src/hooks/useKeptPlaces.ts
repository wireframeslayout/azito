// The part of "nothing moves under the pointer" that keeps rows in their places while the data changes. `useHeldStill` says when.

import { useRef } from 'react';

interface KeptRow {
  key: string;
  /** It left the data and stands where it was. */
  gone: boolean;
}

interface KeptGroup<R extends KeptRow> {
  id: string;
  rows: R[];
}

/**
 * `next` in the places of `previous`: what left stays as a row that is gone, what is new goes to the end of its group, and new
 * groups to the end of the list. Nothing that was on screen moves.
 */
function keepPlaces<R extends KeptRow, G extends KeptGroup<R>>(previous: G[], next: G[]): G[] {
  const coming = new Map(next.flatMap((group) => group.rows.map((row) => [row.key, row] as const)));
  const placed = new Set(previous.flatMap((group) => group.rows.map((row) => row.key)));
  const added = (group: G) => group.rows.filter((row) => !placed.has(row.key));
  const kept = previous.map((group) => {
    const now = next.find((candidate) => candidate.id === group.id);
    const rows = group.rows.map((row) => coming.get(row.key) ?? (row.gone ? row : { ...row, gone: true }));
    return { ...(now ?? group), rows: [...rows, ...(now ? added(now) : [])] };
  });
  const known = new Set(previous.map((group) => group.id));
  const fresh = next.filter((group) => !known.has(group.id)).map((group) => ({ ...group, rows: added(group) }));
  return [...kept, ...fresh.filter((group) => group.rows.length > 0)];
}

/** While `held`, nothing on screen moves. `view` names what is looked at: another view starts over. */
export function useKeptPlaces<R extends KeptRow, G extends KeptGroup<R>>(next: G[], held: boolean, view: string): G[] {
  const shown = useRef({ view, groups: next });
  // Doing this twice for the same input gives the same result, so it can be done while drawing.
  const groups = held && shown.current.view === view ? keepPlaces<R, G>(shown.current.groups, next) : next;
  shown.current = { view, groups };
  return groups;
}
