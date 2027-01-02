import http from 'node:http';
import compress from '@fastify/compress';
import Fastify, { type FastifyInstance } from 'fastify';
import { afterEach, beforeEach, expect, it } from 'vitest';
import { ClientConnections } from '../../modules/clients/ClientConnections';
import { answerUnlessGone } from './answerUnlessGone';

/** Larger than what `compress` leaves alone: only then is it the compression that meets the closed connection. */
const LARGE = { text: 'x'.repeat(5_000) };

const errors: string[] = [];
const connections = new ClientConnections();
let released = 0;
let release: () => void = () => {};
let settled: () => void = () => {};
let app: FastifyInstance;
let port: number;

beforeEach(async () => {
  errors.length = 0;
  released = 0;
  app = Fastify({ logger: { level: 'error', stream: { write: (line: string) => { errors.push(line); } } } });
  await app.register(compress, { global: true, threshold: 1024, encodings: ['gzip', 'deflate'] });
  app.post<{ Querystring: { fail?: string } }>('/work', async (request, reply) => {
    const remove = connections.add(1, () => {});
    reply.raw.once('close', () => { remove(); released += 1; });
    // Work that does not look at its signal: it finishes, or fails, whoever is left to hear of it.
    return answerUnlessGone(reply, async () => {
      await new Promise<void>((resolve) => { release = resolve; });
      setImmediate(settled);
      if (request.query.fail) throw new Error('it failed');
      return LARGE;
    });
  });
  await app.listen({ port: 0, host: '127.0.0.1' });
  port = (app.server.address() as { port: number }).port;
});

afterEach(async () => {
  app.server.closeAllConnections();
  await app.close();
});

interface Answer { status: number; encoding: string | undefined; bytes: number }

function send(agent: http.Agent, encoding: string, path = '/work'): { request: http.ClientRequest; answer: Promise<Answer> } {
  const request = http.request({ agent, port, host: '127.0.0.1', method: 'POST', path, headers: { 'content-type': 'application/json', 'accept-encoding': encoding } });
  const answer = new Promise<Answer>((resolve, reject) => {
    request.on('error', reject);
    request.on('response', (response) => {
      let bytes = 0;
      response.on('data', (chunk: Buffer) => { bytes += chunk.length; });
      response.on('end', () => resolve({ status: response.statusCode!, encoding: response.headers['content-encoding'], bytes }));
    });
  });
  request.end('{}');
  return { request, answer };
}

const idle = () => {};
const working = () => new Promise<void>((resolve) => {
  const look = () => (release !== idle ? resolve() : setImmediate(look));
  look();
});

/** Sends, drops the connection while the work goes on, then lets it finish. */
async function leave(agent: http.Agent, path?: string): Promise<void> {
  release = idle;
  const { request, answer } = send(agent, 'gzip', path);
  answer.catch(() => {});
  await working();
  const closed = released + 1;
  request.destroy();
  while (released < closed) await new Promise((resolve) => setImmediate(resolve));
  const done = new Promise<void>((resolve) => { settled = resolve; });
  release();
  await done;
  await new Promise((resolve) => setTimeout(resolve, 50));
}

it.each(['gzip', 'identity'])('logs nothing for one who left, and answers the next request (%s)', async (encoding) => {
  const agent = new http.Agent({ keepAlive: true, maxSockets: 1 });
  await leave(agent);
  expect(errors).toEqual([]);
  expect(released).toBe(1);

  for (let nth = 0; nth < 2; nth += 1) {
    release = idle;
    const next = send(agent, encoding);
    await working();
    settled = () => {};
    release();
    const answer = await next.answer;
    expect(answer.status).toBe(200);
    expect(answer.encoding).toBe(encoding === 'gzip' ? 'gzip' : undefined);
    expect(answer.bytes).toBeGreaterThan(0);
  }
  expect(errors).toEqual([]);
  agent.destroy();
});

it('still logs work that failed, though nobody is left to answer', async () => {
  const agent = new http.Agent();
  await leave(agent, '/work?fail=1');
  expect(errors.join('')).toContain('it failed');
  agent.destroy();
});
