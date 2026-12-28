import { describe, expect, it } from 'vitest';
import { hasAttributes, lineCells } from './screenAttributes';

const marks = (output: string, row = 0): string => lineCells(output, row).map((c) => (c.inverse ? 'i' : c.dim ? 'd' : '-')).join('');

describe('lineCells', () => {
  it('follows dim and inverse, and their ends', () => {
    expect(marks('a\x1b[2mb\x1b[22mc\x1b[2md\x1b[0me\x1b[2mf\x1b[mg')).toBe('-d-d-d-');
    expect(marks('\x1b[7ma\x1b[27mb\x1b[0;2mc')).toBe('i-d');
  });
  it('does not take the arguments of an extended colour for attributes', () => {
    expect(marks('\x1b[38;5;2ma\x1b[48;2;7;2;0mb\x1b[58;5;7mc')).toBe('---');
    expect(marks('\x1b[38;5;248;2ma')).toBe('d');
  });
  it('keeps the state across lines and reads the asked line only', () => {
    expect(marks('\x1b[2mab\ncd\x1b[0me\nf', 1)).toBe('dd-');
    expect(lineCells('ab\n\x1b[1mcd', 1).map((c) => c.char).join('')).toBe('cd');
  });
  it('tells a capture without attributes', () => {
    expect(hasAttributes('❯ text')).toBe(false);
    expect(hasAttributes('❯ \x1b[2mtext')).toBe(true);
  });
});
