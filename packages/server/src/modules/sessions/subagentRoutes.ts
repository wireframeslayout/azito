import type { FastifyPluginCallback, FastifyReply } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import type { IServerRepository } from '../servers/Server';
import { replyHostReadError, toReadBeforeResponse, toReadResponse } from '../transcripts/readResponse';
import type { TranscriptSource } from '../transcripts/sources/TranscriptSource';
import type { TranscriptSourceProvider } from '../transcripts/sources/TranscriptSourceProvider';
import { conversationHarness } from './harness/conversationHarnesses';
import { SessionError } from './Session';
import type { SessionService } from './SessionService';

export interface SubagentRouteOptions {
  sessionService: Pick<SessionService, 'transcriptOf'>;
  serverRepo: Pick<IServerRepository, 'findByName'>;
  sourceProvider: TranscriptSourceProvider;
}

type SubagentSource = TranscriptSource & Required<Pick<TranscriptSource, 'listSubagents' | 'readSubagent'>>;

/** The subagents of a headless conversation. Which conversation is read is the hub's record, never what the screen says. */
const subagentRoutes: FastifyPluginCallback<SubagentRouteOptions> = (fastify, { sessionService, serverRepo, sourceProvider }, done) => {
  const options = { preHandler: requireOperator('sessions.manage') };

  /** Reads from where the record says the conversation is, and turns a refusal into its status. */
  async function reading<T>(id: string, reply: FastifyReply, read: (source: SubagentSource, sessionId: string) => Promise<T>): Promise<T | FastifyReply> {
    try {
      const { harness, harnessSessionId, serverName, configDir } = sessionService.transcriptOf(Number(id));
      const { records } = conversationHarness(harness);
      const server = serverRepo.findByName(serverName);
      const sources = server ? sourceProvider.forServer(server, configDir) : null;
      if (!sources) return reply.status(501).send({ error: 'unsupported_server' });
      const source = sources.find((s) => s.agentType === records.agent);
      if (!source?.listSubagents || !source.readSubagent) return reply.status(501).send({ error: 'unsupported_agent' });
      return await read(source as SubagentSource, harnessSessionId);
    } catch (err) {
      if (err instanceof SessionError) return reply.status(err.status).send({ error: err.message, code: err.code });
      return replyHostReadError(err, reply);
    }
  }

  registerRoute(fastify, 'GET /api/sessions/:id/subagents', async (request, reply) => reading(request.params.id, reply, async (source, sessionId) => (
    // Before the first message claude has written no file: a conversation with no subagents yet, not a missing one.
    { sessionId, subagents: (await source.listSubagents(sessionId)) ?? [] }
  )), options);

  registerRoute(fastify, 'GET /api/sessions/:id/subagents/:agentId/entries', async (request, reply) => {
    const offset = request.query.offset === undefined ? undefined : Number(request.query.offset);
    const before = request.query.before === undefined ? undefined : Number(request.query.before);
    if (offset !== undefined && before !== undefined) return reply.status(400).send({ error: 'invalid_paging' });
    return reading(request.params.id, reply, async (source, sessionId) => {
      const result = await source.readSubagent(sessionId, request.params.agentId, offset, before);
      if (!result) return reply.status(404).send({ error: 'session_not_found' });
      return 'prevOffset' in result ? toReadBeforeResponse(result) : toReadResponse(result);
    });
  }, options);

  done();
};

export default subagentRoutes;
