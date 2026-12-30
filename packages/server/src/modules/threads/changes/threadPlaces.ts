import type { HostPlatform } from '../../../shared/os/hostEnv';
import { isSameHostPath } from '../../../shared/os/hostPath';
import type { ConversationPlaceRow, RunPlaceRow } from './SqliteThreadPlaceRepository';

export interface ThreadPlace extends ConversationPlaceRow {
  /** The newest run that worked here; null for a folder only conversations used. */
  run: Pick<RunPlaceRow, 'branch' | 'baseBranch' | 'changedFiles'> | null;
}

/**
 * One place per server and path (compared by the host's rules), the most recently active first. `runs` are given oldest
 * first: a place with runs is named after its newest one. A place of conversations only is named after the latest active.
 */
export function collectThreadPlaces(
  runs: RunPlaceRow[],
  conversations: ConversationPlaceRow[],
  platformOf: (serverName: string) => HostPlatform,
): ThreadPlace[] {
  const places: ThreadPlace[] = [];
  const indexOf = (row: ConversationPlaceRow): number => places.findIndex(
    (place) => place.serverName === row.serverName && isSameHostPath(platformOf(row.serverName), place.path, row.path),
  );
  const latest = (a: string, b: string): string => (a > b ? a : b);

  for (const { branch, baseBranch, changedFiles, ...row } of runs) {
    const at = indexOf(row);
    const run = { branch, baseBranch, changedFiles };
    if (at < 0) places.push({ ...row, run });
    else places[at] = { ...row, path: places[at].path, activeAt: latest(places[at].activeAt, row.activeAt), run };
  }
  for (const row of conversations) {
    const at = indexOf(row);
    if (at < 0) places.push({ ...row, run: null });
    else if (row.activeAt > places[at].activeAt) {
      places[at] = places[at].run ? { ...places[at], activeAt: row.activeAt } : { ...row, path: places[at].path, run: null };
    }
  }
  return places.sort((a, b) => b.activeAt.localeCompare(a.activeAt));
}
