import { describe, expect, it, vi } from 'vitest';
import { replaceFile } from './replaceFile';

const failing = (code: string, times: number) => {
  let left = times;
  return vi.fn(() => { if (left-- > 0) throw Object.assign(new Error(code), { code }); });
};

describe('replaceFile', () => {
  it('waits out a momentary hold', () => {
    const rename = failing('EPERM', 3);
    replaceFile('a', 'b', rename, () => undefined);
    expect(rename).toHaveBeenCalledTimes(4);
  });

  it('gives up on a lasting one, and does not wait for another failure', () => {
    expect(() => replaceFile('a', 'b', failing('EBUSY', 100), () => undefined)).toThrow('EBUSY');
    const rename = failing('ENOENT', 100);
    expect(() => replaceFile('a', 'b', rename, () => undefined)).toThrow('ENOENT');
    expect(rename).toHaveBeenCalledTimes(1);
  });
});
