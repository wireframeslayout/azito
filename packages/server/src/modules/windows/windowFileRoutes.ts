import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../shared/auth/requireOperator';
import { answerUnlessGone } from '../../shared/http/answerUnlessGone';
import { registerRoute } from '../../shared/http/registerRoute';
import type { FileSearchService } from '../files/FileSearchService';
import { AgentUnreachableError } from '../servers/transport/AgentUnreachableError';
import { SessionError } from '../sessions/Session';
import type { StartLocation } from '../sessions/StartLocationPolicy';
import type { IWindowRepository } from './Window';
import { locateWindowFolder, windowProjectId, type WindowFolderDeps } from './windowFolder';

export interface WindowFileRouteOptions {
  windowRepo: Pick<IWindowRepository, 'findById'>;
  folders: WindowFolderDeps;
  searchService: Pick<FileSearchService, 'searchNames'>;
}

/** GET /api/windows/:id/files — the `@` file search of a terminal window's chat, in the same range as a conversation's. */
const windowFileRoutes: FastifyPluginCallback<WindowFileRouteOptions> = (fastify, opts, done) => {
  const options = { preHandler: requireOperator('windows.files') };

  registerRoute(fastify, 'GET /api/windows/:id/files', async (request, reply) => {
    const win = opts.windowRepo.findById(Number(request.params.id));
    if (!win) return reply.status(404).send({ error: 'Window not found', code: 'window_not_found' });
    const projectId = windowProjectId(opts.folders, win);
    if (projectId === null) return reply.status(409).send({ error: 'The window belongs to no project', code: 'no_project' });
    let location: StartLocation;
    try {
      location = await locateWindowFolder(opts.folders, win, projectId);
    } catch (err) {
      if (err instanceof SessionError) return reply.status(err.status).send({ error: err.message, code: err.code });
      if (err instanceof AgentUnreachableError) throw err;
      // No git, or a repository git refuses to read: the folder is not one that could be checked, as for the input candidates.
      request.log.warn({ err }, 'window folder check failed');
      return reply.status(409).send({ error: 'The folder of the window could not be checked', code: 'folder_check_failed' });
    }
    return answerUnlessGone(reply, async (signal) => ({ files: await opts.searchService.searchNames(location.server, request.query.q, location.cwd, signal) }));
  }, options);

  done();
};

export default windowFileRoutes;
