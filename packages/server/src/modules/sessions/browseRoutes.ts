import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { answerUnlessGone } from '../../shared/http/answerUnlessGone';
import { registerRoute } from '../../shared/http/registerRoute';
import type { FileSearchService } from '../files/FileSearchService';
import { SessionError } from './Session';
import type { SessionService } from './SessionService';
import type { StartFolders } from './StartFolders';

export interface SessionBrowseRouteOptions {
  sessionService: SessionService;
  startFolders: StartFolders;
  searchService: FileSearchService;
}

/** What the screen of a conversation looks up: where one may start, and the files of the folder one runs in. */
const sessionBrowseRoutes: FastifyPluginCallback<SessionBrowseRouteOptions> = (fastify, opts, done) => {
  const options = { preHandler: requireOperator('sessions.manage') };

  registerRoute(fastify, 'GET /api/sessions/start-folders', async (request, reply) => {
    const { projectId, serverName } = request.query;
    try {
      return await opts.startFolders.list(Number(projectId), serverName);
    } catch (err) {
      if (!(err instanceof SessionError)) throw err;
      return reply.status(err.status).send({ error: err.message, code: err.code });
    }
  }, options);

  // The folder is the conversation's own, checked again as a start would: the general file search (the project folder only) stays as it is.
  registerRoute(fastify, 'GET /api/sessions/:id/files', async (request, reply) => {
    let location;
    try {
      location = await opts.sessionService.searchLocation(Number(request.params.id));
    } catch (err) {
      if (!(err instanceof SessionError)) throw err;
      return reply.status(err.status).send({ error: err.message, code: err.code });
    }
    return answerUnlessGone(reply, async (signal) => ({ files: await opts.searchService.searchNames(location.server, request.query.q, location.cwd, signal) }));
  }, options);

  done();
};

export default sessionBrowseRoutes;
