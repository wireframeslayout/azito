import { cellKey, isError, sheetResolver, type Book, type CellScalar, type SourceCell } from './xlsxBook';
import { parseFormula, type Node, type Reference } from './xlsxFormula';
import { callFunction, finite, isNearlyEqual, settled, toCondition, toNumber, toText, Unsupported, unsupported, type Argument, type Value } from './xlsxFunctions';

export interface Limits { rangeCells: number; totalCells: number; milliseconds: number }
/** Opening a file must not freeze the page: past these, formulas are left uncomputed. */
export const LIMITS: Limits = { rangeCells: 50_000, totalCells: 1_000_000, milliseconds: 200 };
const MAX_CHAIN = 200;

class Exhausted extends Unsupported {}

const DIV_ZERO = { error: '#DIV/0!' };

function compare(operator: string, left: Value, right: Value): Value {
  if (isError(left)) return left;
  if (isError(right)) return right;
  // An empty cell equals the empty string, zero and FALSE.
  const zero = (other: Value): Value => typeof other === 'string' ? '' : typeof other === 'boolean' ? false : 0;
  const a = left ?? zero(right);
  const b = right ?? zero(left);
  if (typeof a === 'number' && typeof b === 'number' && isNearlyEqual(a, b)) return unsupported();
  if (operator === '=' || operator === '<>') {
    const equal = typeof a === 'string' && typeof b === 'string' ? a.toLowerCase() === b.toLowerCase() : a === b;
    return operator === '=' ? equal : !equal;
  }
  // The order of text depends on Excel's locale, and that of mixed types on its own rules.
  if (typeof a !== 'number' || typeof b !== 'number') return unsupported();
  return operator === '<' ? a < b : operator === '>' ? a > b : operator === '<=' ? a <= b : a >= b;
}

function arithmetic(operator: string, left: Value, right: Value): Value {
  const a = toNumber(left);
  if (isError(a)) return a;
  const b = toNumber(right);
  if (isError(b)) return b;
  if (operator === '/') return b === 0 ? DIV_ZERO : finite(a / b);
  if (operator === '^') return (a === 0 && b <= 0) ? unsupported() : finite(a ** b);
  if (operator === '*') return finite(a * b);
  return settled(operator === '+' ? a + b : a - b, Math.max(Math.abs(a), Math.abs(b)));
}

/**
 * Evaluates the formulas of a book that hold no value. It reads only what it is sure to compute as Excel does;
 * `evaluate` answers `undefined` for everything else.
 */
export function createEvaluator(book: Book, options: { truncated?: boolean; limits?: Limits } = {}) {
  const limits = options.limits ?? LIMITS;
  const deadline = performance.now() + limits.milliseconds;
  const memo = new Map<SourceCell, CellScalar | null>();
  const running = new Set<SourceCell>();
  const bounds = new Map<string, { rows: number; columns: number }>();
  const resolve = sheetResolver(book.keys());
  let read = 0;

  const usedArea = (sheet: string) => {
    let area = bounds.get(sheet);
    if (!area) {
      area = { rows: 0, columns: 0 };
      for (const key of book.get(sheet)!.keys()) {
        const [row, column] = key.split(':').map(Number);
        area = { rows: Math.max(area.rows, row + 1), columns: Math.max(area.columns, column + 1) };
      }
      bounds.set(sheet, area);
    }
    return area;
  };

  const spend = (cells: number): void => {
    read += cells;
    if (read > limits.totalCells || performance.now() > deadline) throw new Exhausted();
  };

  const cells = (ref: Reference, current: string): Value[] => {
    const name = (ref.sheet === null ? current : resolve(ref.sheet)) ?? unsupported();
    const sheet = book.get(name) ?? unsupported();
    // Cells beyond the grid's limits were not read: a reference reaching there has no known result.
    if (options.truncated && (ref.bottom === null || ref.right === null || ref.bottom >= 5000 || ref.right >= 100)) return unsupported();
    // Outside the used area every cell is empty, which the supported functions ignore.
    const area = usedArea(name);
    const single = ref.top !== null && ref.top === ref.bottom && ref.left !== null && ref.left === ref.right;
    const top = ref.top ?? 0;
    const left = ref.left ?? 0;
    const bottom = single ? top : Math.min(ref.bottom ?? Infinity, area.rows - 1);
    const right = single ? left : Math.min(ref.right ?? Infinity, area.columns - 1);
    const size = Math.max(0, bottom - top + 1) * Math.max(0, right - left + 1);
    if (size > limits.rangeCells) return unsupported();
    spend(size);
    const values: Value[] = [];
    for (let row = top; row <= bottom; row++) {
      for (let column = left; column <= right; column++) {
        const cell = sheet.get(cellKey(row, column));
        values.push(cell ? valueOf(cell, name) : null);
      }
    }
    return values;
  };

  const valueOf = (cell: SourceCell, sheet: string): Value => {
    if (cell.value !== undefined) return cell.value;
    const known = memo.get(cell);
    if (known !== undefined) return known ?? unsupported();
    if (cell.member !== undefined) return unsupported();
    // A cycle, or a chain too deep to follow.
    if (running.has(cell) || running.size >= MAX_CHAIN) return unsupported();
    const node = cell.formula && cell.formula.kind !== 'array' && cell.formula.text ? parseFormula(cell.formula.text) : null;
    if (!node) { memo.set(cell, null); return unsupported(); }
    running.add(cell);
    try {
      spend(1);
      // A formula that results in an empty cell shows 0.
      const result = run(node, sheet) ?? 0;
      memo.set(cell, result);
      return result;
    } catch (error) {
      if (!(error instanceof Exhausted)) memo.set(cell, null);
      throw error;
    } finally { running.delete(cell); }
  };

  const single = (ref: Reference, sheet: string): Value => {
    if (ref.top === null || ref.left === null || ref.top !== ref.bottom || ref.left !== ref.right) return unsupported();
    return cells(ref, sheet)[0] ?? null;
  };

  const run = (node: Node, sheet: string): Value => {
    if (node.type === 'literal') return node.value;
    if (node.type === 'ref') return single(node.ref, sheet);
    if (node.type === 'unary') {
      const value = run(node.operand, sheet);
      if (node.operator === '+') return value;
      const number = toNumber(value);
      return isError(number) ? number : finite(node.operator === '-' ? -number : number / 100);
    }
    if (node.type === 'binary') {
      const left = run(node.left, sheet);
      const right = run(node.right, sheet);
      if (node.operator === '&') {
        const a = toText(left);
        if (isError(a)) return a;
        const b = toText(right);
        return isError(b) ? b : a + b;
      }
      return ['+', '-', '*', '/', '^'].includes(node.operator) ? arithmetic(node.operator, left, right) : compare(node.operator, left, right);
    }
    return call(node.name, node.args, sheet);
  };

  const call = (name: string, args: Node[], sheet: string): Value => {
    if (name === 'IF') {
      if (args.length !== 3) return unsupported();
      const condition = toCondition(run(args[0], sheet));
      return isError(condition) ? condition : run(args[condition ? 1 : 2], sheet);
    }
    if (name === 'IFERROR') {
      if (args.length !== 2) return unsupported();
      const value = run(args[0], sheet);
      return run(isError(value) ? args[1] : args[0], sheet);
    }
    const values: Argument[] = args.map((arg) => arg.type === 'ref' ? { cells: cells(arg.ref, sheet) } : { value: run(arg, sheet) });
    return callFunction(name, values);
  };

  return {
    /** The value of a cell; `undefined` when it cannot be known here. */
    evaluate(sheet: string, key: string): CellScalar | undefined {
      const cell = book.get(sheet)?.get(key);
      if (!cell) return undefined;
      try {
        if (cell.value === undefined) spend(0);
        return valueOf(cell, sheet) ?? undefined;
      } catch (error) {
        if (error instanceof Unsupported) return undefined;
        throw error;
      }
    },
  };
}
