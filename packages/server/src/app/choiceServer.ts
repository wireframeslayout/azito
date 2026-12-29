import fs from 'fs';
import path from 'path';
import Fastify, { type FastifyInstance } from 'fastify';
import fastifyStatic from '@fastify/static';
import { createTokenVerifier } from '../modules/servers/auth/tokenAuth';
import type { GenerationSide } from '../shared/db/generation/currentGeneration';
import { CURRENT_GENERATION } from '../shared/db/generation/generations';
import { serializeRequestForLog } from '../shared/redactUrlSecrets';
import { addHubVersionHeader } from '../shared/http/hubVersionHeader';

export interface ChoiceServerInput {
  sides: GenerationSide[];
  host: string;
  port: number;
  uiToken: string;
  version: string;
  /** The built frontend; the page that asks is part of it. */
  publicDir: string;
}

const REFUSAL = {
  error: '2 つのデータベースのどちらを続けるかを選ぶまで、使えません / Choose which database to continue with first',
  code: 'generation_choice_required',
};

async function choiceApp(input: ChoiceServerInput, chosen: (generation: number) => void): Promise<FastifyInstance> {
  const app = Fastify({ logger: { serializers: { req: serializeRequestForLog } }, forceCloseConnections: true });
  const verify = createTokenVerifier(input.uiToken);
  // An open screen must not take this version for one that sends no version, i.e. an older one.
  addHubVersionHeader(app, input.version);
  // Judged by the route that matched, like the hub's own hook (apiAuthScope.ts).
  app.addHook('onRequest', async (request, reply) => {
    const route = request.routeOptions.url ?? request.url;
    if (!route.startsWith('/api') || route === '/api/health') return;
    if (request.routeOptions.url === undefined) return reply.status(503).send(REFUSAL);
    if (!verify(request.headers.authorization)) return reply.status(401).send({ error: 'Unauthorized' });
  });
  // Healthy on purpose: an updater that saw a failure would put the older version back, which could never get past this.
  app.get('/api/health', async () => ({ status: 'ok', version: input.version, needsChoice: true }));
  app.get('/api/system/db', async () => ({ choice: { current: CURRENT_GENERATION, sides: input.sides.map(({ generation, summary }) => ({ generation, ...summary })) } }));
  app.post<{ Body: { generation?: unknown } }>('/api/system/db/choice', async (request, reply) => {
    const generation = request.body?.generation;
    const side = input.sides.find((s) => s.generation === generation);
    if (!side) return reply.status(400).send({ error: 'generation must be one of the two listed' });
    reply.raw.once('finish', () => chosen(side.generation));
    return reply.status(202).send({ chosen: side.generation });
  });
  if (fs.existsSync(path.join(input.publicDir, 'index.html'))) {
    await app.register(fastifyStatic, { root: input.publicDir, wildcard: false });
    app.setNotFoundHandler((request, reply) => (request.method === 'GET' ? reply.sendFile('index.html') : reply.status(503).send(REFUSAL)));
  }
  // Terminals and event streams are refused with the reason.
  app.server.on('upgrade', (_request, socket) => {
    socket.end(`HTTP/1.1 503 Service Unavailable\r\nX-Azito-Reason: ${REFUSAL.code}\r\nConnection: close\r\nContent-Length: 0\r\n\r\n`);
  });
  return app;
}

/**
 * The hub while both databases have data the other lacks: it serves nothing but the question, on the hub's own address,
 * and resolves with the generation the operator picked once it has closed again. No database is in use meanwhile.
 */
export async function serveGenerationChoice(input: ChoiceServerInput): Promise<number> {
  let chosen: (generation: number) => void = () => undefined;
  const choice = new Promise<number>((resolve) => { chosen = resolve; });
  const app = await choiceApp(input, chosen);
  await app.listen({ port: input.port, host: input.host });
  app.log.warn('Both this version and an older one have changed their databases: open AZITO in a browser and choose, or stop the hub and run `azito db choose <n>`');
  const generation = await choice;
  await app.close();
  return generation;
}
