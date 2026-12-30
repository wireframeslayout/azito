// What became of an action that is closed, from what the ledger says of it. No React.

import type { RouteResponse } from '@azito/contract';

export type ClosedAction = RouteResponse<'GET /api/actions'>[number];

export type ClosedStatus =
  | 'withdrawn' | 'answered' | 'delivering' | 'arrived' | 'cutOff' | 'unknown' | 'recorded' | 'done' | 'notDelivered'
  | `waiting.${string}` | `failed.${string}`;

/** Why an answer still waits. */
const WAITING = new Set([
  'waiting_input', 'needs_resolution', 'server_unreachable', 'in_terminal', 'archived', 'not_delivered_yet', 'earlier_pending',
  'settings_pending', 'too_many_conversations', 'open_elsewhere', 'blocked',
]);
/** Why an answer was given up. */
const FAILED = new Set([
  'conversation_gone', 'archived', 'not_sent_after_break', 'harness_unsupported', 'unwritable_answer', 'send_failed',
  'conversation_conflict',
]);

/** `arrived` is said only where the hub knows the conversation took it; a word this screen does not know never says so. */
export function closedStatus({ state, sessionId, deliveredAt, deliveryReason }: ClosedAction): ClosedStatus {
  if (state === 'withdrawn') return 'withdrawn';
  // A hub that says nothing of the delivery: only the state is known.
  if (deliveryReason === undefined) return state === 'answered' ? 'answered' : 'done';
  if (deliveryReason === 'delivery_unknown') return 'unknown';
  if (state === 'answered') {
    if (deliveryReason === null) return 'delivering';
    return WAITING.has(deliveryReason) ? `waiting.${deliveryReason}` : 'notDelivered';
  }
  // With the time it was taken, a reason says it was cut off there before its turn began.
  if (deliveredAt !== null) return deliveryReason === null ? 'arrived' : 'cutOff';
  if (deliveryReason !== null) return FAILED.has(deliveryReason) ? `failed.${deliveryReason}` : 'notDelivered';
  return sessionId === null ? 'recorded' : 'done';
}
