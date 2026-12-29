import {
  appendReferenceBlock, formatWindowId, MAX_REFERENCES, referencedNumbers,
  type ComposedMessage, type ConversationReference,
} from '@azito/shared';
import { isOnlyForwarded, type ConversationTarget, type Conversations, type SessionTarget } from './Conversations';

/** The conversation a message is written in. */
export type ReferenceSender = { sessionId: number } | { windowId: number };

export type ComposeReferences = (text: string, sender: ReferenceSender) => ComposedMessage;

export interface ReferenceComposerDeps {
  conversations: Pick<Conversations, 'resolveNumber' | 'resolveSession' | 'atWindow'>;
  isWindowSleeping(windowId: number): boolean;
  /** Whether the agent of a window is at work now. */
  isWindowWorking(windowId: number): boolean;
  /** The activity of a chat as `SessionView` says it. */
  chatActivity(sessionId: number): string;
}

type State = ConversationReference['state'];

function windowState(deps: ReferenceComposerDeps, windowId: number): State {
  if (deps.isWindowSleeping(windowId)) return 'sleeping';
  return deps.isWindowWorking(windowId) ? 'responding' : 'idle';
}

function chatState(deps: ReferenceComposerDeps, chat: SessionTarget): State {
  if (chat.owner === 'cli' && chat.windowId !== null) return windowState(deps, chat.windowId);
  const activity = deps.chatActivity(chat.id);
  return activity === 'running' || activity === 'waiting' ? 'responding' : 'idle';
}

/** An archived chat is not one to talk to, as in messaging. */
function isThere(target: ConversationTarget | null): target is ConversationTarget {
  return target !== null && !(target.kind === 'session' && target.archivedAt !== null);
}

function describe(deps: ReferenceComposerDeps, target: ConversationTarget): ConversationReference {
  const number = formatWindowId(target.number);
  return {
    number,
    kind: target.kind === 'session' ? 'chat' : 'terminal',
    name: (target.kind === 'session' ? target.title : target.label) ?? number,
    project: target.project,
    server: target.serverName,
    state: target.kind === 'session' ? chatState(deps, target) : windowState(deps, target.id),
  };
}

/** The conversation a window itself is in: not the chat that was taken from it. */
function ownConversation(deps: ReferenceComposerDeps, windowId: number): ConversationTarget | null {
  const target = deps.conversations.atWindow(windowId);
  return target && isOnlyForwarded(target, windowId) ? null : target;
}

/**
 * Adds to a message what the W-numbers in it name, read by the hub (never taken from the screen), or says why it cannot be
 * sent. A message without references comes back as it is.
 */
export function createReferenceComposer(deps: ReferenceComposerDeps): ComposeReferences {
  return (text, sender) => {
    const numbers = referencedNumbers(text);
    if (numbers.length === 0) return { text };
    const written = numbers.map(formatWindowId);
    if (numbers.length > MAX_REFERENCES) {
      return { refusal: { status: 400, code: 'too_many_references', error: `A message can name ${MAX_REFERENCES} conversations at most`, numbers: written } };
    }
    const found = numbers.map((number) => ({ number, target: deps.conversations.resolveNumber(number) }));
    const missing = found.filter(({ target }) => !isThere(target)).map(({ number }) => formatWindowId(number));
    if (missing.length > 0) {
      return { refusal: { status: 409, code: 'reference_not_found', error: `No conversation ${missing.join(', ')}`, numbers: missing } };
    }
    const self = 'sessionId' in sender ? deps.conversations.resolveSession(sender.sessionId) : ownConversation(deps, sender.windowId);
    // One entry for a conversation, however many of its numbers the message writes.
    const named = new Map<number, { target: ConversationTarget; writtenAs: string[] }>();
    for (const { number, target } of found as { number: number; target: ConversationTarget }[]) {
      const entry = named.get(target.number) ?? { target, writtenAs: [] };
      if (number !== target.number) entry.writtenAs.push(formatWindowId(number));
      named.set(target.number, entry);
    }
    const references = [...named.values()].map(({ target, writtenAs }): ConversationReference => ({
      ...describe(deps, target),
      ...(writtenAs.length > 0 && { writtenAs }),
      ...(self?.kind === target.kind && self.id === target.id && { self: true as const }),
    }));
    return { text: appendReferenceBlock(text, references) };
  };
}
