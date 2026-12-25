import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { registerRoute } from '../../shared/http/registerRoute';
import type { IServerRepository } from '../servers/Server';
import type { FileSearchService } from '../files/FileSearchService';
import { SessionError } from './Session';
import type { SessionService } from './SessionService';
import type { StartFolders } from './StartFolders';

export interface SessionBrowseRouteOptions {
  sessionService: SessionService;
  serverRepo: IServerRepository;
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

  // The folder is the conversation's own, checked when it was created: the general file search (the project folder only) stays as it is.
  registerRoute(fastify, 'GET /api/sessions/:id/files', async (request, reply) => {
    let session;
    try {
      session = opts.sessionService.detail(Number(request.params.id)).session;
    } catch (err) {
      if (!(err instanceof SessionError)) throw err;
      return reply.status(err.status).send({ error: err.message, code: err.code });
    }
    const server = opts.serverRepo.findByName(session.serverName);
    if (!server || session.archivedAt) return reply.status(409).send({ error: 'The folder of this conversation is not available', code: 'folder_unavailable' });
    const found = await opts.searchService.search(server, { query: request.query.q, root: session.cwd, caseSensitive: false, wholeWord: false, regex: false });
    return { files: found.nameMatches };
  }, options);

  done();
};

export default sessionBrowseRoutes;
