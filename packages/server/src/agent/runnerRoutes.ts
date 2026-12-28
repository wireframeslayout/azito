import type { FastifyPluginCallback } from 'fastify';
import { reachHub } from './reachHub';
import {
  RUNNER_ROUTES_PREFIX, runnerRequests, type RunnerOp, type RunnerRequest,
} from '../shared/sessionRunner/agentWire';
import { SessionError } from '../modules/sessions/Session';
import type { AgentRunners } from './agentRunners';

type Handlers = { [K in RunnerOp]: (request: RunnerRequest<K>) => Promise<object> };

/** What each request does, on this machine's files and processes. */
function handlers(runners: AgentRunners): Handlers {
  const known = (ids: string[]) => ({ conversationIds: () => ids });
  return {
    launch: async ({ hubId, dbGeneration, timing, ...request }) => (
      // A hub from before schedules names no time for work: it is kept as long as before.
      { toolsUnavailable: await runners.launch({ hubId, dbGeneration }, { ...timing, hublessWorkMs: timing.hublessWorkMs ?? timing.hublessMs }, request) }
    ),
    'reach-hub': async ({ url }) => ({ reachable: await reachHub(url) }),
    'write-cli-tools': async ({ sessionId, content, ...scope }) => ({ path: runners.writeCliTools(scope, sessionId, content) }),
    ready: async (scope) => {
      await runners.ready(scope);
      return { ready: true };
    },
    'claude-home': async () => runners.claudeHome(),
    'end-claudes': async ({ conversationIds, processes }) => {
      await runners.endClaudes(conversationIds, processes);
      return { ended: true };
    },
    key: async ({ ref, ...scope }) => ({ key: runners.host(scope).keyOf(ref) }),
    'what-runs': async ({ sessionId, conversationIds, ...scope }) => ({ running: await runners.host(scope, known(conversationIds)).whatRuns(sessionId) }),
    'open-elsewhere': async ({ sessionId, conversationIds, ...scope }) => ({ running: await runners.host(scope, known(conversationIds)).openElsewhere(sessionId) }),
    'confirm-stopped': async ({ sessionId, conversationIds, launches, ...scope }) => (
      { confirmed: await runners.host(scope, known(conversationIds)).confirmStopped(sessionId, launches) }
    ),
    'end-orphans': async ({ sessionId, conversationIds, ...scope }) => ({ ended: await runners.host(scope, known(conversationIds)).endOrphans(sessionId) }),
    probe: async ({ sessionId, ...scope }) => ({ state: await runners.host(scope).probe(sessionId) }),
    stop: async ({ sessionId, ifIdle, ...scope }) => {
      await runners.host(scope).stop(sessionId, ifIdle);
      return {};
    },
    remove: async ({ sessionId, ...scope }) => {
      await runners.host(scope).remove(sessionId);
      return {};
    },
    stored: async (scope) => ({ sessionIds: await runners.stored(scope) }),
    started: async ({ ref, instance, ...scope }) => ({ started: await runners.host(scope).hasStarted(ref, instance) }),
    output: async ({ ref, afterSeq, ...scope }) => ({ records: await runners.host(scope).readOutput(ref, afterSeq) }),
    ledger: async ({ ref, ...scope }) => ({ entries: [...await runners.host(scope).readLedger(ref)] }),
    'error-text': async ({ ref, ...scope }) => ({ text: await runners.host(scope).errorText(ref) }),
  };
}

/** `POST /api/runners/<op>`, behind the agent token. A refusal keeps its status and code for the hub to pass on. */
const runnerRoutes: FastifyPluginCallback<{ runners: AgentRunners }> = (fastify, { runners }, done) => {
  const table = handlers(runners);
  for (const op of Object.keys(runnerRequests) as RunnerOp[]) {
    fastify.post(`${RUNNER_ROUTES_PREFIX}/${op}`, async (request, reply) => {
      const parsed = runnerRequests[op].safeParse(request.body);
      if (!parsed.success) return reply.status(400).send({ error: 'Invalid request' });
      try {
        return await (table[op] as (input: unknown) => Promise<object>)(parsed.data);
      } catch (err) {
        if (err instanceof SessionError) return reply.status(err.status).send({ error: err.message, code: err.code });
        request.log.error({ err }, `runner ${op} failed`);
        return reply.status(500).send({ error: err instanceof Error ? err.message : String(err) });
      }
    });
  }
  done();
};

export default runnerRoutes;
