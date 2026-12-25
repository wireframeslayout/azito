import type { FastifyPluginCallback } from 'fastify';
import { requireOperator } from '../../../shared/auth/requireOperator';
import type { CliWrapperState } from './cliWrapper';
import type { ConfirmationGate } from './ConfirmationGate';

/** `GET /api/system/db` = whether the upgrade is confirmed; `POST /api/system/db/confirm` = use this version (operator only). */
const generationRoutes: FastifyPluginCallback<{ gate: ConfirmationGate; cliWrapper: () => CliWrapperState }> = (fastify, { gate, cliWrapper }, done) => {
  fastify.get('/api/system/db', async () => ({ ...gate.status(), cliWrapper: cliWrapper() }));

  fastify.post('/api/system/db/confirm', { preHandler: requireOperator('system.db_confirm') }, async (_request, reply) => {
    const refusal = await gate.confirmByOperator();
    if (refusal) return reply.status(409).send({ error: refusal, code: 'update_in_progress' });
    return gate.status();
  });

  done();
};

export default generationRoutes;
