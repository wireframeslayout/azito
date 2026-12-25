import type { FastifyReply, FastifyRequest } from 'fastify';
import type { ConfirmationGate, BlockedReason } from './ConfirmationGate';

type StartsWork = (body: Record<string, unknown>) => boolean;

const always: StartsWork = () => true;
const withLaunch: StartsWork = (body) => body.launch !== undefined;
const withCommand: StartsWork = (body) => body.command !== undefined;

/** The routes that start an agent or a run, or end one to start it again. A new such route belongs here. */
export const EXECUTION_ROUTES: Readonly<Record<string, StartsWork>> = {
  'POST /api/units/:id/execute': always,
  'POST /api/units/:id/follow-up': always,
  'POST /api/units/:id/approve-plan': always,
  'POST /api/tasks/:id/approve-execution': always,
  'POST /api/tasks/:id/retry': always,
  'POST /api/tasks/:id/answer': always,
  'POST /api/tasks/:id/recover-session': always,
  'POST /api/tasks/:id/restore': always,
  'POST /api/windows/:id/launch-agent': always,
  'POST /api/windows/:id/respawn': always,
  'POST /api/servers/:name/mux/workspaces': withLaunch,
  'POST /api/servers/:name/mux/workspaces/:workspace/windows': withLaunch,
  'POST /api/servers/:name/mux/windows/:ref/panes/open': withCommand,
};

const MESSAGES: Record<BlockedReason, string> = {
  upgrade_unconfirmed: 'この版の確認中のため、実行できません（「この版を使う」または azito db confirm） / Not confirmed yet: press "Use this version" or run `azito db confirm`',
  rollback_in_progress: '前の版に戻す処理中のため、実行できません / A rollback is in progress',
};

/** A preHandler for every route: refuses the ones above with 409 while the gate is closed, before anything has changed. */
export function executionGateHook(gate: ConfirmationGate) {
  return async (request: FastifyRequest, reply: FastifyReply): Promise<FastifyReply | void> => {
    const startsWork = EXECUTION_ROUTES[`${request.method} ${request.routeOptions.url}`];
    if (!startsWork || !startsWork((request.body ?? {}) as Record<string, unknown>)) return;
    const reason = gate.blockedReason();
    if (reason) return reply.status(409).send({ error: MESSAGES[reason], code: reason });
  };
}
