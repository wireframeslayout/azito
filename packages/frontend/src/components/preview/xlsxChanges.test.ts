import { describe, expect, it } from 'vitest';
import { doubtfulCells, formulaStates } from './xlsxChanges';
import type { SourceCell } from './xlsxBook';
import type { Sheets } from './xlsxSheets';

const sheet = (cells: Array<[number, number, object]>): Sheets => [{ name: 'S', celldata: cells.map(([r, c, v]) => ({ r, c, v })) }] as Sheets;
const running = (first: number) => sheet([[0, 0, { v: first, ct: { t: 'n' } }],
  ...Array.from({ length: 3000 }, (_, i): [number, number, object] => [i, 1, { f: i ? `=B${i}+1` : '=A1', v: 0 }]),
  [0, 3, { f: '=Z1*2', v: 0 }]]);

describe('formulas affected by an edit', () => {
  it('follows a long chain without stalling, and leaves unrelated formulas alone', () => {
    const started = performance.now();
    const states = formulaStates(new Map(), running(1), running(2));
    expect(performance.now() - started).toBeLessThan(2000);
    expect(states.filter((state) => !state.untouched)).toHaveLength(3000);
    expect(states.find((state) => state.key === '0:3')!.untouched).toBe(true);
    expect(states.find((state) => state.key === '99:1')!.value).toBe(101);
  });

  const before = (formula: string, cached: number) => new Map([['Sheet1', new Map<string, SourceCell>([['0:0', { value: 1 }], ['0:1', { value: cached, formula: { text: formula, xml: '', kind: 'normal' } }]])]]);
  const named = (name: string, first: object, formula: string): Sheets => [{ name, celldata: [{ r: 0, c: 0, v: first }, { r: 0, c: 1, v: { f: formula, v: 2 } }] }] as Sheets;

  it('takes a number turned into text for a change', () => {
    const formula = '=IF(A1=1,2,3)';
    const [state] = formulaStates(before(formula, 2), named('Sheet1', { v: 1, ct: { t: 'n' } }, formula), named('Sheet1', { v: '1', ct: { t: 'g' } }, formula));
    expect(state).toMatchObject({ untouched: false, value: 3 });
  });

  it('follows a reference that spells the sheet in another case', () => {
    const formula = '=sheet1!A1*2';
    const [state] = formulaStates(before(formula, 2), named('Sheet1', { v: 1, ct: { t: 'n' } }, formula), named('Sheet1', { v: 3, ct: { t: 'n' } }, formula));
    expect(state).toMatchObject({ untouched: false, value: 6 });
  });

  it('does not vouch for a shown value that is off by a digit that shows', () => {
    const shown = (value: number): Sheets => [{ name: 'Sheet1', celldata: [{ r: 0, c: 0, v: { v: 1000000000000.01, ct: { t: 'n' } } }, { r: 0, c: 1, v: { f: '=A1*1', v: value } }] }] as Sheets;
    const loaded = named('Sheet1', { v: 1000000000000, ct: { t: 'n' } }, '=A1*1');
    expect(doubtfulCells(before('A1*1', 1000000000000), loaded, shown(1000000000000))).toHaveLength(1);
    expect(doubtfulCells(before('A1*1', 1000000000000), loaded, shown(1000000000000.01))).toEqual([]);
  });

  it('stays fast when thousands of cells change beside thousands of unrelated formulas', () => {
    const wide = (value: number, formula: (row: number) => string): Sheets => sheet(Array.from({ length: 5000 }, (_, r) => r).flatMap((r): Array<[number, number, object]> => [
      [r, 0, { v: value, ct: { t: 'n' } }], [r, 1, { v: value, ct: { t: 'n' } }], [r, 50, { f: formula(r), v: 0 }], [r, 51, { f: formula(r), v: 0 }]]));
    for (const formula of [() => '=$Z$1', (r: number) => `=SUM(A${r + 6000}:B${r + 6001})`]) {
      const started = performance.now();
      formulaStates(new Map(), wide(1, formula), wide(2, formula));
      expect(performance.now() - started).toBeLessThan(1500);
    }
  });
});
