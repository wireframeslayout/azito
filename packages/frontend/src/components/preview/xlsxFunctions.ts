import { isError, type CellScalar, type XlsxError } from './xlsxBook';

/** Thrown for anything whose result this cannot be sure to match Excel on. */
export class Unsupported extends Error {}
export const unsupported = (): never => { throw new Unsupported(); };

/** A value inside a calculation; `null` is an empty cell. */
export type Value = CellScalar | null;
/** An argument of a function: the cells of a reference, or one computed value. */
export type Argument = { cells: Value[] } | { value: Value };

export const finite = (value: number): number => Number.isFinite(value) ? value : unsupported();

/** The 15 significant digits Excel shows, compares and rounds by. It calculates with the full double, and so does this. */
const digits15 = (value: number): number => Number(value.toPrecision(15));

/** Two different doubles Excel may take for the same number. */
export const isNearlyEqual = (a: number, b: number): boolean => a !== b && Math.abs(a - b) <= 1e-14 * Math.max(Math.abs(a), Math.abs(b));

/**
 * The result of adding numbers up to `largest` in size. Excel turns some results that are only rounding noise into 0:
 * which ones is not documented, so such a result is not known.
 */
export const settled = (value: number, largest: number): number => value !== 0 && Math.abs(value) <= 1e-14 * largest ? unsupported() : finite(value);

/** A whole number out of `value`; unknown where the last digits of the double decide it (`110*1.1` is 121.00000000000001). */
function whole(value: number, mode: (value: number) => number): number {
  const result = mode(value);
  return result === mode(digits15(value)) ? result : unsupported();
}

export function toNumber(value: Value): number | XlsxError {
  if (isError(value)) return value;
  if (typeof value === 'number') return value;
  if (typeof value === 'boolean') return value ? 1 : 0;
  // Excel turns some text into numbers according to its locale: not something to guess.
  return value === null ? 0 : unsupported();
}

export function toText(value: Value): string | XlsxError {
  if (isError(value) || typeof value === 'string') return value;
  if (value === null) return '';
  if (typeof value === 'boolean') return value ? 'TRUE' : 'FALSE';
  const size = Math.abs(value);
  return size >= 1e11 || (size !== 0 && size < 1e-9) ? unsupported() : String(digits15(value));
}

export function toCondition(value: Value): boolean | XlsxError {
  if (isError(value)) return value;
  return typeof value === 'string' ? unsupported() : Boolean(value);
}

export function round(value: number, digits: number, mode: (scaled: number) => number): number {
  if (!Number.isInteger(digits) || Math.abs(digits) > 15) return unsupported();
  const factor = 10 ** Math.abs(digits);
  const rounded = whole(digits >= 0 ? Math.abs(value) * factor : Math.abs(value) / factor, mode);
  return finite(Math.sign(value) * (digits >= 0 ? rounded / factor : rounded * factor));
}

/** The numbers SUM and its kind add up: text and booleans inside cells are ignored, typed ones only when they are numbers. */
function numbers(args: Argument[]): number[] | XlsxError {
  const found: number[] = [];
  for (const argument of args) {
    if ('cells' in argument) {
      for (const value of argument.cells) {
        if (isError(value)) return value;
        if (typeof value === 'number') found.push(value);
      }
    } else if (isError(argument.value)) return argument.value;
    else if (typeof argument.value === 'number') found.push(argument.value);
    else return unsupported();
  }
  return found;
}

function total(values: number[]): number {
  let sum = 0;
  let largest = 0;
  for (const value of values) {
    sum += value;
    largest = Math.max(largest, Math.abs(value), Math.abs(sum));
  }
  return settled(sum, largest);
}

const AGGREGATES: Record<string, (values: number[]) => CellScalar> = {
  SUM: total,
  MIN: (values) => values.reduce((a, b) => Math.min(a, b), values.length ? Infinity : 0),
  MAX: (values) => values.reduce((a, b) => Math.max(a, b), values.length ? -Infinity : 0),
  AVERAGE: (values) => values.length ? finite(total(values) / values.length) : { error: '#DIV/0!' },
};

/** The functions of one or two numbers. */
const NUMERIC: Record<string, { arity: number; apply: (a: number, b: number) => number }> = {
  ABS: { arity: 1, apply: (a) => Math.abs(a) },
  INT: { arity: 1, apply: (a) => whole(a, Math.floor) },
  ROUND: { arity: 2, apply: (a, digits) => round(a, digits, Math.round) },
  ROUNDUP: { arity: 2, apply: (a, digits) => round(a, digits, Math.ceil) },
  ROUNDDOWN: { arity: 2, apply: (a, digits) => round(a, digits, Math.floor) },
};

const has = (table: object, name: string): boolean => Object.prototype.hasOwnProperty.call(table, name);

/** Functions whose arguments are all evaluated (IF and IFERROR are the evaluator's own). */
export function callFunction(name: string, args: Argument[]): Value {
  if (has(AGGREGATES, name)) {
    const values = args.length ? numbers(args) : unsupported();
    return Array.isArray(values) ? AGGREGATES[name](values) : values;
  }
  if (name === 'COUNT') return args.every((argument) => 'cells' in argument) ? args.reduce((count, argument) => count + ('cells' in argument ? argument.cells.filter((value) => typeof value === 'number').length : 0), 0) : unsupported();
  if (name === 'COUNTA') return args.every((argument) => 'cells' in argument) ? args.reduce((count, argument) => count + ('cells' in argument ? argument.cells.filter((value) => value !== null).length : 0), 0) : unsupported();
  const numeric = has(NUMERIC, name) ? NUMERIC[name] : unsupported();
  if (args.length !== numeric.arity) return unsupported();
  const values: number[] = [];
  for (const argument of args) {
    // A reference to a single cell stands for its value.
    const value = 'cells' in argument ? (argument.cells.length === 1 ? argument.cells[0] : unsupported()) : argument.value;
    const number = toNumber(value);
    if (isError(number)) return number;
    values.push(number);
  }
  return finite(numeric.apply(values[0], values[1]));
}
