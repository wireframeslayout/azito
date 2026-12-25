import type { FastifyInstance, InjectOptions } from 'fastify';

export type Call = [method: NonNullable<InjectOptions['method']>, url: string, payload?: unknown, headers?: Record<string, string>];

const TIMESTAMP = /\d{4}-\d{2}-\d{2}[ T]\d{2}:\d{2}:\d{2}(\.\d+)?Z?/g;

/** What the server answers to each call: status, content type and body, with the times of the run taken out. */
export async function recordResponses(app: FastifyInstance, calls: Call[], replace: Record<string, string> = {}) {
  const records = [];
  for (const [method, url, payload, headers] of calls) {
    const res = await app.inject({
      method, url, headers: { ...(typeof payload === 'string' && { 'content-type': 'application/json' }), ...headers },
      ...(payload !== undefined && { payload: payload as string | object }),
    });
    let text = res.body.replace(TIMESTAMP, '<time>');
    for (const [from, to] of Object.entries(replace)) text = text.split(from).join(to);
    // A path of a Windows host reads as the recorded one: `\\` is one separator in JSON.
    text = text.replace(/<root>[^"]*/g, (path) => path.replaceAll('\\\\', '/'));
    records.push(`${method} ${url} ${payload === undefined ? '' : JSON.stringify(payload)} -> ${res.statusCode} ${String(res.headers['content-type'] ?? '')}\n${text}`);
  }
  return records;
}
