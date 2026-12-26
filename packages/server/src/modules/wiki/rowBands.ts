// The row numbers of a folder's pages lie in one band of their own, so that a search reads the index for those rows only:
// what other projects hold is never looked at, whatever its size. The index is rebuilt from the files, so this needs no
// column of its own. A band only narrows what is read: which pages may be seen is always asked by folder as well.
import type { Database } from 'better-sqlite3';

/** Rows of one folder. Numbers stay exact in JavaScript for two million folders. */
const BAND = 2 ** 32;

/** `[first, last]` row numbers. Bound with `CAST(? AS INTEGER)`: a number bound as a float is not used as a range. */
export type RowRange = [number, number];

export const BETWEEN_ROWS = 'BETWEEN CAST(? AS INTEGER) AND CAST(? AS INTEGER)';

const rangeOf = (slot: number): RowRange => [slot * BAND, (slot + 1) * BAND - 1];

function slotOf(db: Database, folder: string): number | null {
  const id = db.prepare('SELECT id FROM wiki_pages WHERE folder = ? LIMIT 1').pluck().get(folder) as number | undefined;
  return id === undefined ? null : Math.floor(id / BAND);
}

/** The bands of the folders that hold a page. */
export function rowRanges(db: Database, folders: string[]): RowRange[] {
  return folders.flatMap((folder) => {
    const slot = slotOf(db, folder);
    return slot === null ? [] : [rangeOf(slot)];
  });
}

/** Asked before the page's old row is removed, so that a folder keeps its band. */
export function nextRowId(db: Database, folder: string): number {
  const last = db.prepare('SELECT MAX(id) FROM wiki_pages').pluck().get() as number | null;
  const slot = slotOf(db, folder) ?? (last === null ? 1 : Math.floor(last / BAND) + 1);
  const [first, end] = rangeOf(slot);
  const top = db.prepare(`SELECT MAX(id) FROM wiki_pages WHERE id ${BETWEEN_ROWS}`).pluck().get(first, end) as number | null;
  const next = (top ?? first) + 1;
  if (next > end) throw new Error('The wiki index of this folder is out of row numbers; restarting the hub builds it anew');
  return next;
}
