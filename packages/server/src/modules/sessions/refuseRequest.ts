import { denyResponse } from '../../shared/sessionRunner/records';

/**
 * Where a question or a permission request of the agent arrives. It is recorded (on the turn) before this answers it.
 * This version cannot show one to the user, so it is refused with the reason: the agent goes on and says what it needs,
 * instead of waiting forever for an answer nobody can give.
 */
export type RequestAnswerer = (request: Record<string, unknown>) => Record<string, unknown>;

export const REFUSED_MESSAGE = 'This AZITO chat cannot show questions or permission prompts yet, so the request was refused. Do not retry it; ask in plain text and end your turn.';

export const refuseRequest: RequestAnswerer = () => denyResponse(REFUSED_MESSAGE);
