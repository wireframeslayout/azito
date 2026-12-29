import type { RouteResponse } from '@azito/contract';
import { messageReasonGroup, type MessageReasonGroup } from '@azito/shared';

export type MessageState = RouteResponse<'GET /api/messages'>[number]['state'];

/** Groups with nothing the user can do about them. */
const NO_NEXT_STEP: readonly MessageReasonGroup[] = ['gone', 'unreadMoved'];

/**
 * The keys (in the `messages` dictionary) that word a message's state, why it is not read yet or failed, and what to do.
 * A read message and one with no reason have only the state.
 */
export function messageStatus(state: MessageState, reason: string | null): { stateKey: string; reasonKey: string | null; nextKey: string | null } {
  const stateKey = `state.${state}`;
  if (state === 'read' || reason === null) return { stateKey, reasonKey: null, nextKey: null };
  const group = messageReasonGroup(reason);
  if (group === null) return { stateKey, reasonKey: state === 'failed' ? 'reason.failed' : 'reason.notDelivered', nextKey: null };
  return { stateKey, reasonKey: `reason.${group}`, nextKey: NO_NEXT_STEP.includes(group) ? null : `next.${group}` };
}
