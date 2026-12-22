import { describe, expect, it } from 'vitest';
import { formulaStates } from './xlsxChanges';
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
});
