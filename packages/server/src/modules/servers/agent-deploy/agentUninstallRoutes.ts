import type { FastifyPluginCallback } from 'fastify';
import { z } from 'zod';
import type { KeyedMutex } from '../../../shared/keyedMutex';
import { registerRoute } from '../../../shared/http/registerRoute';
import { requireOperator } from '../../../shared/auth/requireOperator';
import { HostProfileError } from '../../../shared/os/hostProfile';
import type { IServerRepository } from '../Server';
import { runningConversationsRefusal, type ServerConversationsPort } from '../ServerConversationsPort';
import type { AgentInstaller } from './AgentInstaller';
import { AgentUnreachableError } from '../transport/AgentUnreachableError';

export interface AgentUninstallRoutesOptions {
  serverRepo: Pick<IServerRepository, 'findByName'>;
  agentInstaller: Pick<AgentInstaller, 'uninstallFromWindowsHost'>;
  /** The per-server-name lock the other server routes, the updater and the watchdog take. */
  serverIsolationMutex: Pick<KeyedMutex, 'withLock'>;
  hubId: string;
  /** The chat conversations: their runners are processes from the agent's folder. */
  conversations: Pick<ServerConversationsPort, 'release'>;
}

const bodySchema = z.object({
  removeMisao: z.boolean().default(false),
  /** Go on although the agent cannot be reached to say what still runs there: what is left is then left. */
  evenIfUnreachable: z.boolean().default(false),
}).strict();

const notCheckedRefusal = {
  error: 'conversations_not_checked',
  message: 'agent に届かないため、このサーバーの会話を確かめられません。agent を起こしてから、もう一度実行してください。'
    + '確かめずに消す場合は、evenIfUnreachable を付けて実行してください（残ったランナーは、自分で終わるまで残ります）。',
};

/**
 * `POST /api/servers/:name/agent/uninstall`: takes the agent off its host (Windows only in this release; Linux / macOS are #499).
 * Operator-only in both auth modes: it deletes software on a machine. It never touches the server row: `DELETE /api/servers/:name`
 * does that, so a host that is offline can still be forgotten. The answer is `{ ok, steps }`, one entry per step with its outcome
 * (`done` / `absent` / `failed` / `skipped` and why), and `ok` is false when any step failed. A host that cannot be reached at all is
 * an error answer (nothing was done).
 *
 * Runs inside the server's lock and reads the server again there, so it cannot interleave with a reinstall, an update, or the watchdog
 * restarting the agent it is removing.
 */
const agentUninstallRoutes: FastifyPluginCallback<AgentUninstallRoutesOptions> = (fastify, opts, done) => {
  const { serverRepo, agentInstaller, serverIsolationMutex, conversations, hubId } = opts;

  registerRoute(
    fastify,
    'POST /api/servers/:name/agent/uninstall',
    async (request, reply) => {
      const body = bodySchema.safeParse(request.body ?? {});
      if (!body.success) return reply.status(400).send({ error: 'invalid_body', message: body.error.message });
      return serverIsolationMutex.withLock(request.params.name, async () => {
        const srv = serverRepo.findByName(request.params.name);
        if (!srv) return reply.status(404).send({ error: 'Server not found' });
        // `hostProfile` null is a Unix agent registered before the OS was kept.
        if (srv.type !== 'agent' || srv.hostProfile?.platform !== 'win32') {
          throw new HostProfileError('unsupported_os', `Removing the agent from its host is only supported for Windows agents in this release; for a Linux or macOS host, remove it by hand — tracked in #499.`);
        }
        const sshHost = srv.sshHost || srv.host;
        if (!sshHost) return reply.status(400).send({ error: 'No SSH host configured for this server' });
        // Only this hub's: the runners of another hub are not touched (the folder stays while one of them runs from it).
        let working: string[];
        try {
          working = await conversations.release(srv, { mustReach: !body.data.evenIfUnreachable });
        } catch (err) {
          if (!(err instanceof AgentUnreachableError)) throw err;
          return reply.status(409).send(notCheckedRefusal);
        }
        if (working.length > 0) return reply.status(409).send(runningConversationsRefusal(working));
        return agentInstaller.uninstallFromWindowsHost(sshHost, { removeMisao: body.data.removeMisao, hubId });
      });
    },
    { preHandler: requireOperator('servers.agent_uninstall') },
  );

  done();
};

export default agentUninstallRoutes;
