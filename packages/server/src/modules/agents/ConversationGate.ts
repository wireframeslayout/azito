// The one gate a conversation is opened or resumed through, whatever does it (a chat's runner aside, which is the holder's
// own): it answers who holds the conversation, and refuses anyone else.
import type { ProgramLaunch } from './WorkerLaunch';

/** What is about to be launched. */
export interface ResumeTarget {
  /** The conversations it is known to resume. */
  ids?: readonly (string | null | undefined)[];
  /** A command a user wrote: any conversation ID found in it counts, however the argument is written. */
  command?: string;
  /** The window it is launched in; null for a new one. */
  windowId: number | null;
}

/** A conversation the target's own window holds: what is launched there is this, not what the caller would have built. */
export interface HeldConversation {
  /** Every ID the conversation has had or its CLI is in. */
  ids: readonly string[];
  /** A workflow step's: its window is given no key to the hub. */
  forStep: boolean;
  /**
   * Rejects while a `claude` of the conversation is still running. Asked before a line is typed into the window: a new
   * launch makes a new key, and the one that runs would lose the hub's tools.
   */
  assertNotRunning(): Promise<void>;
  /** The CLI with the conversation's own settings (model, effort, permission mode, configuration folder). */
  launch(): Promise<ProgramLaunch>;
}

export interface IConversationGate {
  /** Throws `ConversationHeldError` when a conversation the target names is held by another than its window. */
  assert(target: ResumeTarget): void;
  /** `assert`, then `run`, with no conversation changing hands in between. */
  launching<T>(target: ResumeTarget, run: (held: HeldConversation | null) => Promise<T>): Promise<T>;
  /** Runs `run` while nothing else is done with the conversation whose CLI window this is; at once for any other window. */
  exclusiveForWindow<T>(windowId: number, run: () => Promise<T>): Promise<T>;
  /** The window was put to sleep or closed: what was given to what ran in it stops. */
  windowStopped(windowId: number): void;
}

/** Two writers would fork the conversation. */
export class ConversationHeldError extends Error {
  constructor(readonly conversationId: string, readonly holder: 'chat' | 'cli') {
    super(holder === 'chat'
      ? 'This conversation is held by a chat: open it in a CLI window from the chat'
      : 'This conversation is open in another CLI window: use that window, or take it back into the chat first');
    this.name = 'ConversationHeldError';
  }
}
