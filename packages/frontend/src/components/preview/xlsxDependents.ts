import type { Reference } from './xlsxFormula';

export interface ReadingFormula {
  sheet: string;
  key: string;
  /** `null`: what it reads cannot be told from its text, so any edit may affect it. */
  refs: Reference[] | null;
}
interface CellName { sheet: string; key: string }
interface RangeEntry { ref: Reference; formula: ReadingFormula }

/** Looking further than this would stall the page: every formula then counts as affected. */
const MAX_VISITS = 2_000_000;
/** A range wider than this is kept once for its sheet, not once per column. */
const MAX_COLUMNS = 100;

const nameOf = ({ sheet, key }: CellName): string => `${sheet}!${key}`;
const push = <T>(map: Map<string, T[]>, key: string, value: T): void => { const list = map.get(key); if (list) list.push(value); else map.set(key, [value]); };

/** The formulas by what they read: single cells by their name, ranges by column. `null` when there is too much to index. */
function indexOf(formulas: ReadingFormula[]) {
  let size = 0;
  const cells = new Map<string, ReadingFormula[]>();
  const ranges = new Map<string, RangeEntry[]>();
  for (const formula of formulas) {
    for (const ref of formula.refs ?? []) {
      size += ref.left === null || ref.right === null ? 1 : Math.min(ref.right - ref.left + 1, MAX_COLUMNS);
      if (size > MAX_VISITS) return null;
      // Excel ignores the case of a sheet's name.
      const sheet = (ref.sheet ?? formula.sheet).toLowerCase();
      if (ref.top !== null && ref.top === ref.bottom && ref.left !== null && ref.left === ref.right) push(cells, `${sheet}!${ref.top}:${ref.left}`, formula);
      else if (ref.left === null || ref.right === null || ref.right - ref.left >= MAX_COLUMNS) push(ranges, `${sheet}!`, { ref, formula });
      else for (let column = ref.left; column <= ref.right; column++) push(ranges, `${sheet}!${column}`, { ref, formula });
    }
  }
  return { cells, ranges };
}

const covers = ({ ref }: RangeEntry, row: number, column: number): boolean => row >= (ref.top ?? 0) && row <= (ref.bottom ?? Infinity)
  && column >= (ref.left ?? 0) && column <= (ref.right ?? Infinity);

/**
 * The formulas (as `sheet!key`) that were edited or read, directly or through others, an edited cell. `membersOf` gives
 * the cells an array formula fills: they change with it.
 */
export function affectedFormulas(formulas: ReadingFormula[], changed: CellName[], membersOf: (sheet: string, key: string) => string[]): Set<string> {
  const affected = new Set<string>();
  if (!changed.length) return affected;
  const everything = (): Set<string> => new Set(formulas.map(nameOf));
  const index = indexOf(formulas);
  if (!index) return everything();
  const { cells, ranges } = index;
  const queue = [...changed];
  const affect = (formula: ReadingFormula): void => {
    const name = nameOf(formula);
    if (affected.has(name)) return;
    affected.add(name);
    queue.push(formula);
    for (const key of membersOf(formula.sheet, formula.key)) queue.push({ sheet: formula.sheet, key });
  };
  const own = new Set(changed.map(nameOf));
  for (const formula of formulas) if (formula.refs === null || own.has(nameOf(formula))) affect(formula);
  let visits = 0;
  for (let next = 0; next < queue.length; next++) {
    const sheet = queue[next].sheet.toLowerCase();
    const [row, column] = queue[next].key.split(':').map(Number);
    for (const formula of cells.get(`${sheet}!${row}:${column}`) ?? []) affect(formula);
    cells.delete(`${sheet}!${row}:${column}`);
    for (const bucket of [`${sheet}!${column}`, `${sheet}!`]) {
      const entries = ranges.get(bucket);
      if (!entries?.length) continue;
      visits += entries.length;
      if (visits > MAX_VISITS) return everything();
      // One that covers this cell is done with: it need not be looked at for the next one.
      ranges.set(bucket, entries.filter((entry) => {
        if (!covers(entry, row, column)) return true;
        affect(entry.formula);
        return false;
      }));
    }
  }
  return affected;
}
