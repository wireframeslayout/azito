import type { FastifyInstance, InjectOptions } from 'fastify';

export type Call = [method: NonNullable<InjectOptions['method']>, url: string, payload?: unknown, headers?: Record<string, string>];

const TIMESTAMP = /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g;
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

/** What the server answers to each call: status, content type and body, with the times of the run taken out. */
export async function recordResponses(app: FastifyInstance, calls: Call[], replace: Record<string, string> = {}) {
  const records = [];
  for (const [method, url, payload, headers] of calls) {
    const res = await app.inject({
      method, url, headers: { ...(typeof payload === 'string' && { 'content-type': 'application/json' }), ...headers },
      ...(payload !== undefined && { payload: payload as string | object }),
    });
    let text = res.body.replace(TIMESTAMP, '<time>').replace(CLOCK, '"$1":0');
    for (const [random, name] of RANDOM_NAMES) text = text.replace(random, name);
    let record = `${method} ${url} ${payload === undefined ? '' : JSON.stringify(payload)} -> ${res.statusCode} ${String(res.headers['content-type'] ?? '')}\n${text}`;
    for (const [from, to] of Object.entries(replace)) record = record.split(from).join(to);
    records.push(record);
  }
  return records;
}
