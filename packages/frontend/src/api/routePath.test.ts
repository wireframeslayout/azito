// Every path written by hand in the screens is a path of the route it names (test files may load the contract's values).
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import { contract, type ContractKey, type RouteDefinition } from '@azito/contract';
import { pathProblem, REQUIRED_QUERY } from './routePath';

const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}'], { query: '?raw', import: 'default', eager: true });
const BY_HAND = /^(callApiAt|callApiWithStatusAt|contractPathAt)$/;
const HOLE = 'x';

/** The path as written, each `${...}` as one segment's worth of text. Null: built elsewhere (the run-time check has it). */
function written(node: ts.Expression): { path: string; checkQuery: boolean } | null {
  if (ts.isAsExpression(node)) return written(node.expression);
  if (ts.isStringLiteralLike(node)) return { path: node.text, checkQuery: true };
  if (!ts.isTemplateExpression(node) || !node.head.text.startsWith('/')) return null;
  const path = node.head.text + node.templateSpans.map((span) => HOLE + span.literal.text).join('');
  const mark = path.indexOf('?');
  // A hole in the query may be a whole query (`?${params}`).
  return { path, checkQuery: mark === -1 || !path.slice(mark).includes(HOLE) };
}

function problemsOf(file: string, text: string): string[] {
  const problems: string[] = [];
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node) && ts.isIdentifier(node.expression) && BY_HAND.test(node.expression.text)) {
      const [key, path] = node.arguments;
      const seen = key && ts.isStringLiteralLike(key) && path ? written(path) : null;
      const problem = seen && pathProblem((key as ts.StringLiteralLike).text as ContractKey, seen.path, seen.checkQuery);
      if (problem) problems.push(`${file}: ${problem}`);
    }
    ts.forEachChild(node, visit);
  };
  visit(ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX));
  return problems;
}

describe('paths written by hand', () => {
  // Parses every source file: more than the default 5 s on a busy machine.
  it('are paths of the route they name', { timeout: 60_000 }, () => {
    expect(Object.entries(sources).flatMap(([file, text]) => problemsOf(file, text))).toEqual([]);
  });

  it('knows the required query names of the contract', () => {
    const required = Object.entries(contract as Record<string, RouteDefinition>).flatMap(([key, route]) => {
      const names = Object.entries(route.query?.shape ?? {}).filter(([, schema]) => !(schema as { safeParse: (v: unknown) => { success: boolean } }).safeParse(undefined).success);
      return names.length ? [[key, names.map(([name]) => name)]] : [];
    });
    expect(REQUIRED_QUERY).toEqual(Object.fromEntries(required));
  });

  it('finds a path of another route', () => {
    expect(pathProblem('GET /api/servers/:name', '/servers/local/status')).toContain('is not a path of');
    expect(pathProblem('GET /api/servers/:name/status', '/servers//status')).toContain('is not a path of');
    expect(pathProblem('GET /api/servers/:name/files/binary', '/servers/a/files/binary?path=b')).toContain('projectId');
    expect(pathProblem('GET /api/media/*', '/media/a/b')).toBeNull();
  });
});
