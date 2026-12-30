import type { z } from 'zod';
import type { actionContentSchema } from '@azito/contract';
import type { CommandState, TurnState } from '../sessions/Session';

export type ActionContent = z.infer<typeof actionContentSchema>;
export type ActionKind = ActionContent['kind'];
export type ActionState = 'open' | 'answered' | 'done' | 'withdrawn';

export type ActionAnswer =
  | { action: 'choose'; optionId: string; comment?: string }
  | { action: 'comment'; comment: string }
  | { action: 'done'; comment?: string };

/** A confirmation or a to-do of a thread. */
export interface Action extends ActionContent {
  id: number;
  requestId: string;
  threadId: number;
  runId: number | null;
  sessionId: number | null;
  rev: number;
  state: ActionState;
  answer: ActionAnswer | null;
  withdrawnReason: string | null;
  createdAt: string;
  updatedAt: string;
  answeredAt: string | null;
  deliveredAt: string | null;
  /**
   * A fixed word: why an answer still waits, or (`done`) why it never reached the conversation, or (with `deliveredAt`)
   * was cut off there before its turn began.
   */
  deliveryReason: string | null;
}

/** An open action with the project of its thread. */
export type OpenAction = Action & { projectId: number | null };

/** An answer to hand to the conversation that asked, as the message of this ID. */
export interface UndeliveredAnswer {
  action: Action;
  commandId: string;
}

/** A handed-over answer and what has become of the message that carries it. */
export interface FollowedAnswer {
  id: number;
  deliveredAt: string | null;
  deliveryReason: string | null;
  /** The message is one that went on with a cut-off answer. */
  continued: boolean;
  turnState: TurnState;
  turnStartedAt: string | null;
  turnReason: string | null;
  commandState: CommandState;
}

/** The conversation and execution that asked; both null for one made through the API. */
export interface ActionOrigin {
  sessionId: number | null;
  runId: number | null;
}

/** What is sent to make one. Only the optional fields have a value when left out; `irreversible` does not. */
export type NewAction =
  & { requestId: string }
  & Pick<ActionContent, 'kind' | 'title' | 'irreversible'>
  & Partial<Pick<ActionContent, 'detail' | 'options' | 'recommended' | 'evidence' | 'blocks'>>;

export type ActionEdit = { rev: number } & Partial<Omit<ActionContent, 'kind'>>;

export class ActionError extends Error {
  constructor(
    readonly status: 400 | 404 | 409,
    readonly code: string,
    message: string,
    readonly details: Record<string, unknown> = {},
  ) {
    super(message);
  }
}
