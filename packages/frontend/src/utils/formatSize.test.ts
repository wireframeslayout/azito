import { describe, expect, it } from 'vitest';
import { formatSize, formatSizeCompact } from './formatSize';

describe('formatSize', () => {
  it('goes up to GB', () => {
    expect([512, 44 * 1024, 2.1 * 1024 ** 2, 2.4 * 1024 ** 3].map(formatSize)).toEqual(['512 B', '44.0 KB', '2.1 MB', '2.4 GB']);
  });
  it('keeps a compact size short', () => {
    expect([512, 3 * 1024, 44.4 * 1024, 2.1 * 1024 ** 2, 212 * 1024].map(formatSizeCompact)).toEqual(['512 B', '3 KB', '44 KB', '2.1 MB', '212 KB']);
  });
});
