import type { Effort, PermissionMode } from '@azito/contract';

export interface ConversationSettings {
  model: string | null;
  effort: Effort | null;
  permissionMode: PermissionMode;
  /** Without it the agent is not given the tools that write files. */
  writes: boolean;
}

export interface NewStepConversation extends ConversationSettings {
  taskId: number;
  projectId: number;
  serverName: string;
  cwd: string;
  title: string;
}

/** Where a conversation stands with one of its messages. */
export interface StepTurn {
  /** The conversation's W-number. */
  number: number;
  /** The message's turn; null before it is written down. */
  turn: { state: 'accepted' | 'running' | 'completed' | 'interrupted' | 'broken' | 'failed'; reason: string | null } | null;
  /** In a turn: a message's or one of its own. */
  working: boolean;
  background: boolean;
  scheduled: boolean;
  /** What the latest turn came to, the conversation's own turns included. */
  lastResult: { end: 'completed' | 'interrupted' | 'failed' | 'broken'; reason: string | null; reply: string } | null;
  /** The first question or permission request that waits for the user. */
  requestId: number | null;
}

/** Every place for a running conversation is taken: nothing was accepted, and the same message can be sent later. */
export class NoPlaceError extends Error {}

/** What the steps need of the conversations that carry them out. */
export interface StepConversations {
  create(input: NewStepConversation): Promise<{ sessionId: number }>;
  /** Why the conversation cannot be gone on with at all, or null. */
  absence(sessionId: number): 'gone' | 'archived' | 'in_terminal' | null;
  /** Whether a message can still go to the conversation. */
  usable(sessionId: number): boolean;
  /** Takes the settings for the messages that follow. */
  adjust(sessionId: number, settings: ConversationSettings): Promise<void>;
  /** A message ID is accepted once. Rejects with `NoPlaceError` when it has to be tried later, and accepts none that is called off. */
  send(sessionId: number, message: { id: string; text: string }, calledOff: AbortSignal): Promise<void>;
  look(sessionId: number, commandId: string): StepTurn;
  /** Whether background work of the agent runs now. */
  hasBackground(sessionId: number): boolean;
  /** Stops the turn, the background work and what is scheduled. Resolves when none of it is left; rejects when some is. */
  stop(sessionId: number): Promise<void>;
  /** Ends the process of a conversation that does nothing, so that it lets go of its folder. */
  release(sessionId: number): Promise<void>;
  /** Step completion has extra guards: a schedule or open request means the conversation must stay attached. */
  releaseAfterStep(sessionId: number): Promise<void>;
  /** Stops one message's turn and nothing else: does nothing when that turn is over, whatever runs or waits after it. */
  stopMessage(sessionId: number, commandId: string): Promise<void>;
  onChanged(listener: (sessionId: number) => void): () => void;
}
