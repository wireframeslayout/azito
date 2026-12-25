// The calls of the hub's API that are not yet typed by the contract, per file (untypedCalls.txt). The list only gets
// shorter: a new call goes through contractClient, and a converted one comes off.
import ts from 'typescript';
import { describe, expect, it } from 'vitest';
import list from './untypedCalls.txt?raw';

/** What the list may add up to. Lower it with the list. */
const UNTYPED_COUNT = 82;

/** The two files that are the client itself; every other one is watched, those beside them included. */
const sources = import.meta.glob<string>(['../**/*.{ts,tsx}', '!../**/*.test.{ts,tsx}', '!./client.ts', '!./contractClient.ts'], { query: '?raw', import: 'default', eager: true });

const REQUESTS = new Set(['api', 'apiWithStatus']);
const BY_PATH = new Set(['fetchBlob', 'uploadFile', 'postFormWithProgress']);
/** `api/client`, however it is reached from a file (`../api/client`, `./client` inside api/). */
const fromClient = (file: string, specifier: string) =>
  /(^|\/)api\/client(\.ts)?$/.test(specifier) || (file.startsWith('./') && /^\.\/client(\.ts)?$/.test(specifier));

/** The local names a file gives the client's functions, and the namespaces it imports the client as. */
function clientNames(file: string, source: ts.SourceFile): { functions: Map<string, string>; namespaces: Set<string> } {
  const functions = new Map<string, string>();
  const namespaces = new Set<string>();
  for (const statement of source.statements) {
    if (!ts.isImportDeclaration(statement) || !ts.isStringLiteral(statement.moduleSpecifier)) continue;
    if (!fromClient(file, statement.moduleSpecifier.text)) continue;
    const bindings = statement.importClause?.namedBindings;
    if (bindings && ts.isNamespaceImport(bindings)) namespaces.add(bindings.name.text);
    else if (bindings) for (const element of bindings.elements) functions.set(element.name.text, (element.propertyName ?? element.name).text);
  }
  return { functions, namespaces };
}

/** A file or multipart call is typed when its path comes from the contract. */
function typedPath(node: ts.Expression | undefined): boolean {
  return !!node && ts.isCallExpression(node) && ts.isIdentifier(node.expression) && /^contractPath(At)?$/.test(node.expression.text);
}

/** The literal beginning of a URL argument. */
function beginningOf(node: ts.Expression | undefined): string {
  if (!node) return '';
  if (ts.isStringLiteralLike(node)) return node.text;
  if (ts.isTemplateExpression(node)) return node.head.text;
  if (ts.isBinaryExpression(node)) return beginningOf(node.left);
  return '';
}

/** `fetch('/api/…')` or `xhr.open(method, '/api/…')`: a request made past the client. */
function isDirect({ expression, arguments: args }: ts.CallExpression): boolean {
  let name = '';
  if (ts.isIdentifier(expression)) name = expression.text;
  else if (ts.isPropertyAccessExpression(expression)) name = expression.name.text;
  if (name === 'fetch') return beginningOf(args[0]).startsWith('/api');
  return name === 'open' && beginningOf(args[1]).startsWith('/api');
}

function untypedCalls(file: string, text: string): number {
  const source = ts.createSourceFile(file, text, ts.ScriptTarget.Latest, false, ts.ScriptKind.TSX);
  const { functions, namespaces } = clientNames(file, source);
  const imported = ({ expression }: ts.CallExpression) => {
    if (ts.isIdentifier(expression)) return functions.get(expression.text);
    if (ts.isPropertyAccessExpression(expression) && ts.isIdentifier(expression.expression) && namespaces.has(expression.expression.text)) {
      return expression.name.text;
    }
    return undefined;
  };
  let count = 0;
  const visit = (node: ts.Node) => {
    if (ts.isCallExpression(node)) {
      const name = imported(node) ?? '';
      if (REQUESTS.has(name) || (BY_PATH.has(name) && !typedPath(node.arguments[0])) || isDirect(node)) count += 1;
    }
    ts.forEachChild(node, visit);
  };
  visit(source);
  return count;
}

const found = Object.entries(sources)
  .map(([file, text]) => [file.replace(/^\.\.\//, '').replace(/^\.\//, 'api/'), untypedCalls(file, text)] as const)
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

  it.each([
    ['an alias', "import { api as request } from '../api/client'; request('/x');"],
    ['a namespace', "import * as client from '../api/client'; client.api('/x');"],
    ['fetch', "fetch(`/api/servers/${name}`);"],
    ['window.fetch', "window.fetch('/api/x');"],
    ['XMLHttpRequest', "request.open('POST', `/api${path}`);"],
    ['an untyped file path', "import { fetchBlob } from '../api/client'; fetchBlob('/x');"],
  ])('counts %s', (_name, code) => {
    expect(untypedCalls('../x.ts', code)).toBe(1);
  });

  it.each([
    "import { fetchBlob } from '../api/client'; fetchBlob(contractPath('GET /api/x'));",
    "fetch('/assets/a.json'); window.open('about:blank', '_blank');",
    'const api = makeSomething(); api();',
  ])('and not %s', (code) => {
    expect(untypedCalls('../x.ts', code)).toBe(0);
  });
});
