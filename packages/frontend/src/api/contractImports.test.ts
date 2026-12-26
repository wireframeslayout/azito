import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { forbiddenModules } from '../../scripts/forbidContractInBundle';

/**
 * The contract is zod: a value import would put zod and every schema into the bundle. The screens need its types only
 * (the route key carries the method and path), so whatever reaches it or zod is `import type` / `export type`. The build
 * looks at the bundle itself too (scripts/forbidContractInBundle.ts).
 */
const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true });

const FORBIDDEN = /^(zod|@azito\/contract)(\/|$)|(^|\/)contract\/(src|dist)(\/|$)/;

/** The module a statement loads at run time, if it loads one. */
function loadedModule(node: ts.Node): ts.Expression | undefined {
  if (ts.isImportDeclaration(node)) return node.importClause?.isTypeOnly ? undefined : node.moduleSpecifier;
  if (ts.isExportDeclaration(node)) return node.isTypeOnly ? undefined : node.moduleSpecifier;
  if (ts.isCallExpression(node) && node.expression.kind === ts.SyntaxKind.ImportKeyword) return node.arguments[0];
  return undefined;
}

function forbiddenImports(file: string, text: string): string[] {
  const found: string[] = [];
  const visit = (node: ts.Node) => {
    const specifier = loadedModule(node);
    if (specifier && ts.isStringLiteralLike(specifier) && FORBIDDEN.test(specifier.text)) found.push(specifier.text);
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return found;
}

describe('zod and @azito/contract in the frontend', () => {
  // Parses every source file: more than the default 5 s on a busy machine.
  it('are only ever imported as types', { timeout: 60_000 }, () => {
    expect(Object.keys(sources).length).toBeGreaterThan(100);
    expect(Object.entries(sources).flatMap(([file, text]) => forbiddenImports(file, text).map((m) => `${file}: ${m}`))).toEqual([]);
  });

  it.each([
    "import { contract } from '@azito/contract';",
    "import { contract } from '@azito/contract/dist/index.js';",
    "import { type ContractKey } from '@azito/contract';",
    "import '@azito/contract';",
    "export { contract } from '@azito/contract';",
    "export * from 'zod';",
    "import { z } from 'zod/mini';",
    "const load = () => import('zod');",
    "import { contract } from '../../../contract/src';",
  ])('the check catches %s', (code) => {
    expect(forbiddenImports('x.ts', code)).toHaveLength(1);
  });

  it.each([
    "import type { ContractKey } from '@azito/contract';",
    "export type { ContractKey } from '@azito/contract';",
    "type Key = import('@azito/contract').ContractKey;",
    "import { callApi } from './contractClient';",
  ])('and allows %s', (code) => {
    expect(forbiddenImports('x.ts', code)).toEqual([]);
  });

  it('knows the modules in a bundle', () => {
    expect(forbiddenModules(['/r/node_modules/zod/v4/core.js', '/r/packages/contract/dist/index.js', 'C:\\r\\node_modules\\zod\\index.js'])).toHaveLength(3);
    expect(forbiddenModules(['/r/packages/frontend/src/api/contractClient.ts', '/r/node_modules/zodiac/index.js'])).toEqual([]);
  });
});
