import { describe, expect, it } from 'vitest';

/**
 * The contract is zod: a value import would put zod and every schema into the bundle. The screens need its types only
 * (the route key carries the method and path), so every import of it is `import type`.
 */
const sources = import.meta.glob<string>('../**/*.{ts,tsx}', { query: '?raw', import: 'default', eager: true });
const VALUE_IMPORT = /^\s*(?:import|export)\s+(?!type\s)[^;]*?from\s+['"]@azito\/contract['"]|import\(\s*['"]@azito\/contract['"]\s*\)\s*(?:\.then|;)/m;

describe('@azito/contract in the frontend', () => {
  it('is only ever imported as types', () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(Object.keys(sources).filter((file) => VALUE_IMPORT.test(sources[file]))).toEqual([]);
  });
});
