import type { FastifyInstance, InjectOptions } from 'fastify';

export type Call = [method: NonNullable<InjectOptions['method']>, url: string, payload?: unknown, headers?: Record<string, string>];

const TIMESTAMP = /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?(Z|[+-]\d{2}:?\d{2})?/g;
/** Times a file system gives, and the stamp the storage upload puts in front of a name. */
const CLOCK = /"(mtime|mtimeMs|currentMtime|elapsedMs)":[\d.]+/g;
/** The random name of an upload's staging file, and the stamp in front of a stored upload's name. */
const RANDOM_NAMES: [RegExp, string][] = [[/\.azito-upload-[0-9a-f]+\.part/g, '.azito-upload-<random>.part'], [/\b\d{13}_/g, '<now>_']];

/**
 * The bodies a route that reads one must keep treating alike: announced as JSON but empty or broken, and of types Fastify
 * reads differently or not at all. With the headers of a caller who is refused, they show what is answered first.
 */
export function bodyVariants(method: Call[0], url: string, headers: Record<string, string> = {}): Call[] {
  return [
    ['', 'application/json'],
    ['{oops', 'application/json'],
    ['x=1', 'text/plain'],
    ['<a/>', 'application/xml'],
  ].map(([payload, type]) => [method, url, payload, { 'content-type': type, ...headers }]);
}

/**
 * The spellings one directory has in a record: as given, escaped in JSON, with `/` (git prints Windows paths so), and
 * percent-encoded in a URL. A Windows path is matched whatever the case (drive letter).
 */
function spellingsOf(dir: string): RegExp {
  const slashed = dir.replaceAll('\\', '/');
  const spellings = [dir, JSON.stringify(dir).slice(1, -1), slashed, encodeURIComponent(dir), encodeURIComponent(slashed)];
  const pattern = spellings.map((spelling) => spelling.replace(/[.*+?^${}()|[\]\\]/g, '\\$&')).join('|');
  return new RegExp(pattern, /^[A-Za-z]:/.test(dir) ? 'gi' : 'g');
}

/**
 * A record with what differs from run to run and from host to host taken out: times, random names, the test's directories
 * (`replace`, directory -> name) and, in the paths below them, the Windows separator.
 */
export function normalizeRecord(record: string, replace: Record<string, string> = {}): string {
  let text = record.replace(TIMESTAMP, '<time>').replace(CLOCK, '"$1":0');
  for (const [random, name] of RANDOM_NAMES) text = text.replace(random, name);
  for (const [dir, name] of Object.entries(replace)) text = text.replace(spellingsOf(dir), name);
  // Below a replaced directory the separators read as `/`: `\\` (a backslash of a JSON string is a pair; a single one is
  // an escape of the text and is left), and `%5C` or `%2F` in a URL.
  return text.replace(/<[a-z]+>(?:[^"'\s&\\]|\\\\)*/g, (path) => path.replace(/\\\\|%5C|%2F/g, '/'));
}

/** What the server answers to each call: status, content type and body, normalized (see normalizeRecord). */
export async function recordResponses(app: FastifyInstance, calls: Call[], replace: Record<string, string> = {}) {
  const records = [];
  for (const [method, url, payload, headers] of calls) {
    const res = await app.inject({
      method, url, headers: { ...(typeof payload === 'string' && { 'content-type': 'application/json' }), ...headers },
      ...(payload !== undefined && { payload: payload as string | object }),
    });
    const sent = payload === undefined ? '' : JSON.stringify(payload);
    records.push(normalizeRecord(`${method} ${url} ${sent} -> ${res.statusCode} ${String(res.headers['content-type'] ?? '')}\n${res.body}`, replace));
  }
  return records;
}
