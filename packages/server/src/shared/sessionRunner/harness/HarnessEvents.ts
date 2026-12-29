// What a line of a harness (the program that runs the AI) means to the runner and the hub. Both read lines only through a
// `HarnessReader`; an event says what one line says by itself, never what follows from earlier ones.
import type { CommandEnd } from '../records';

export type RequestKind = 'question' | 'permission';

export type HarnessEvent =
  /** Messages the line is about. `released`: the harness is done with them, they are part of no turn any more. */
  | { kind: 'commands'; ids: string[]; started: boolean; end: CommandEnd | null; reason?: string; usage?: Record<string, unknown>; released: boolean }
  /** The harness began a turn. `schedule`: it says a schedule did (under `turnId`, no message's ID). */
  | { kind: 'turn_began'; schedule: { turnId: string | null } | null }
  | { kind: 'turn_ended'; end: CommandEnd; reason: string | null; reply: string }
  /** The ID of the conversation it is in. */
  | { kind: 'conversation'; conversationId: string }
  /** The background tasks, all of them; only when the list changed. */
  | { kind: 'background'; tasks: { id: string; description: string }[] }
  /** A question or a permission request: the harness waits until it is answered. */
  | {
    kind: 'request'; requestId: string; requestKind: RequestKind; tool: string;
    input: Record<string, unknown> | null; suggestions: Record<string, unknown>[];
  }
  /** A request that cannot be answered: it is only turned down. */
  | { kind: 'unanswerable'; requestId: string }
  | { kind: 'request_cancelled'; requestId: string }
  /** The answer to a request for a title; null when it gave none. */
  | { kind: 'title'; title: string | null }
  /** The answer to a change of the permission mode; `refused`: why not. */
  | { kind: 'mode_answer'; requestId: string; refused: string | null }
  /** Text in progress, in the shape the screen reads: shown to who is watching, never recorded. */
  | { kind: 'partial'; data: Record<string, unknown> };

export interface HarnessReader {
  /** A line that is not known gives none. */
  events(data: Record<string, unknown>): HarnessEvent[];
  /** Kinds the hub records turns from: kept even when the output file is at its limit. */
  isEssential(data: Record<string, unknown>): boolean;
  /** What is kept of a line too large to keep whole. */
  shortened(data: Record<string, unknown>): Record<string, unknown>;
}

/** What a request that is not allowed is answered with, whatever the harness. */
export function denyResponse(message: string): Record<string, unknown> {
  return { behavior: 'deny', message };
}

const MAX_TEXT = 2000;

export const cutText = (value: unknown): unknown => (typeof value === 'string' ? value.slice(-MAX_TEXT) : value);

/** A shortened record with these fields of the line. */
export function keptFields(data: Record<string, unknown>, fields: readonly string[]): Record<string, unknown> {
  const kept: Record<string, unknown> = { truncated: true };
  for (const field of fields) if (data[field] !== undefined) kept[field] = data[field];
  if (data.stderrTail !== undefined) kept.stderrTail = cutText(data.stderrTail);
  return kept;
}
