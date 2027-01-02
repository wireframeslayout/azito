import type { FastifyReply } from 'fastify';
import { MisaoServiceError, type MisaoServiceErrorCode } from './MisaoServiceError';

/** The HTTP status of a refusal (`MisaoServiceError`): the operation did not happen, and the caller can show why. */
export const MISAO_ERROR_STATUS: Record<MisaoServiceErrorCode, number> = {
  usage: 400,
  not_managed: 409,
  custom_socket: 409,
  other_install: 409,
  duplicate_load: 409,
  not_installed: 409,
  busy: 409,
  lock_foreign: 409,
  daemon_not_ready: 502,
  app_control_blocked: 409,
  update_failed: 502,
  unsupported_host: 409,
  transfer_failed: 502,
};

/** Runs a misao operation and answers its refusal as `{ error, code }`; anything else is not this route's to explain. */
export async function runMisaoOperation<T>(reply: FastifyReply, operation: () => Promise<T>): Promise<T | FastifyReply> {
  try {
    return await operation();
  } catch (err) {
    if (!(err instanceof MisaoServiceError)) throw err;
    return reply.status(MISAO_ERROR_STATUS[err.code]).send({ error: err.message, code: err.code });
  }
}
