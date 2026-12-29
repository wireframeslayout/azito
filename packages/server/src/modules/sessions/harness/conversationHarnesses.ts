import type { HarnessProcesses } from '../host/harness/HostHarness';
import { SessionError } from '../Session';
import { claudeHarness } from './claudeHarness';
import type { ConversationHarness } from './ConversationHarness';

const HARNESSES: readonly ConversationHarness[] = [claudeHarness];

/** What a conversation made through the API runs on. */
export const NEW_CONVERSATION_HARNESS = claudeHarness;

/** Null: a row written by a version that has a harness this one has not. */
export function findConversationHarness(name: string): ConversationHarness | null {
  return HARNESSES.find((harness) => harness.name === name) ?? null;
}

/** For what would start or drive the harness: refused for one this version does not have, never run as another. */
export function conversationHarness(name: string): ConversationHarness {
  const harness = findConversationHarness(name);
  if (harness) return harness;
  throw new SessionError(409, 'harness_unsupported', `This version cannot run conversations of the harness "${name}"`);
}

/**
 * The programs that may have a conversation open. Where its harness cannot be told (no row any more, or an unknown name),
 * every one this version knows: not being able to tell is not "nothing runs".
 */
export function processesOf(name: string | undefined): readonly HarnessProcesses[] {
  const harness = name === undefined ? null : findConversationHarness(name);
  return (harness ? [harness] : HARNESSES).map(({ processes }) => processes);
}
