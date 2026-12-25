// The calls of the hub's API that are not yet typed by the contract, per file (untypedCalls.txt). The list only gets
// shorter: a new call goes through contractClient, and a converted one comes off.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import list from './untypedCalls.txt?raw';

/** What the list may add up to. Lower it with the list. */
const UNTYPED_COUNT = 75;

const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!../api/**'], { query: '?raw', import: 'default', eager: true });

const REQUESTS = new Set(['api', 'apiWithStatus']);
const BY_PATH = new Set(['fetchBlob', 'uploadFile', 'postFormWithProgress']);

/** A file or multipart call is typed when its path comes from the contract. */
function typedPath(node: ts.Expression | undefined): boolean {
  return !!node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^contractPath(At)?$/.test(node.expression.text);
}

function untypedCalls(file: string, text: string): number {
  let count = 0;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression)) {
      const name = node.expression.text;
      if (REQUESTS.has(name) || (BY_PATH.has(name) && !typedPath(node.arguments[0]))) count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return count;
}

const found = Object.entries(sources)
  .map(([file, text]) => [file.replace(/^\.\.\//, ''), untypedCalls(file, text)] as const)
  .filter(([, count]) => count > 0)
  .sort(([a], [b]) => (a < b ? -1 : 1));

describe('calls of the API outside the contract', () => {
  // Parses every source file: more than the default 5 s on a busy machine.
  it('are only those listed', { timeout: 60_000 }, () => {
    expect(found.map(([file, count]) => `${file} ${count}`)).toEqual(list.split('\n').filter((line) => line && !line.startsWith('#')));
  });

  it('add up to what was left', () => {
    expect(found.reduce((sum, [, count]) => sum + count, 0)).toBe(UNTYPED_COUNT);
  });
});
