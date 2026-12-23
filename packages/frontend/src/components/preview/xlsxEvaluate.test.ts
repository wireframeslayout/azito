import { describe, expect, it } from 'vitest';
import { cellKey, type Book, type SourceCell } from './xlsxBook';
import { createEvaluator } from './xlsxEvaluate';

const formula = (text: string): SourceCell => ({ formula: { text, xml: '', kind: 'normal' } });
function bookOf(cells: Array<[number, number, SourceCell['value'] | SourceCell]>): Book {
  return new Map([['S', new Map(cells.map(([r, c, v]): [string, SourceCell] => [cellKey(r, c), typeof v === 'object' && v !== null && 'formula' in v ? v : { value: v as SourceCell['value'] }]))]]);
}

describe('the arithmetic of doubles', () => {
  const result = (text: string, value: SourceCell['value'] = 1) => createEvaluator(bookOf([[0, 0, value], [0, 1, formula(text)]])).evaluate('S', cellKey(0, 1));

  it('does not round between the steps', () => {
    expect(result('IF(1/3*3=1,100,0)')).toBe(100);
    expect(result('A1/3', 2)).toBe(2 / 3);
    expect(result('ROUNDDOWN(110*1.1,0)')).toBe(121);
    expect(result('ROUND(2.345*100,0)')).toBe(235);
    expect(result('A1&"円"', 0.1 + 0.2)).toBe('0.3円');
  });

  it('leaves alone what only the last digits of a double decide', () => {
    for (const text of ['1000000000000000+1-1000000000000000', 'SUM(1000000000000000,1,-1000000000000000)', '0.1+0.2=0.3', '0.1+0.2-0.3', 'IF(0.1+0.2>0.3,1,2)', 'ROUNDUP(110*1.1,0)', 'INT(0.29*100)', 'ROUND(1.005,2)']) {
      expect([text, result(text)]).toEqual([text, undefined]);
    }
  });

  it('finds a sheet whatever the case of its name', () => {
    expect(result('s!A1*2', 3)).toBe(6);
  });
});

describe('formula evaluation limits', () => {
  it('clips whole-sheet ranges to the used cells and finishes at once', () => {
    const book = bookOf([[0, 0, 1], [1, 0, 2], [0, 30, formula('SUM(A1:Z1048576)')], [0, 31, formula('SUM(B1:XFD1048576)')],
      ...Array.from({ length: 10 }, (_, i): [number, number, SourceCell] => [i + 2, 30, formula('COUNTA($C$1:$D$1048576)')])]);
    const started = performance.now();
    const evaluator = createEvaluator(book);
    expect(evaluator.evaluate('S', cellKey(0, 30))).toBe(3);
    expect(evaluator.evaluate('S', cellKey(2, 30))).toBe(0);
    evaluator.evaluate('S', cellKey(0, 31));
    expect(performance.now() - started).toBeLessThan(1000);
  });

  it('gives up on a heavy sheet within its time, without hanging', () => {
    const cells: Array<[number, number, SourceCell]> = [];
    for (let row = 0; row < 3000; row++) cells.push([row, 0, formula('VLOOKUP(1,B1:C3000,2,FALSE)')]);
    for (let step = 0; step < 30; step++) cells.push([step, 3, formula(`SUM(A1:D3000)+D${step + 2}`)]);
    const started = performance.now();
    const evaluator = createEvaluator(bookOf(cells));
    for (const key of cells.map(([r, c]) => cellKey(r, c))) expect(evaluator.evaluate('S', key)).toBeUndefined();
    expect(performance.now() - started).toBeLessThan(2000);
  });

  it('leaves a cycle, a too large range and a truncated whole column uncomputed', () => {
    const book = bookOf([[0, 0, formula('B1')], [0, 1, formula('A1')], [0, 2, formula('SUM(D1:D100)')], [99, 3, 1]]);
    expect(createEvaluator(book).evaluate('S', cellKey(0, 0))).toBeUndefined();
    expect(createEvaluator(book, { limits: { rangeCells: 10, totalCells: 100, milliseconds: 200 } }).evaluate('S', cellKey(0, 2))).toBeUndefined();
    expect(createEvaluator(bookOf([[0, 0, 1], [0, 1, formula('SUM(A:A)')]]), { truncated: true }).evaluate('S', cellKey(0, 1))).toBeUndefined();
  });
});
