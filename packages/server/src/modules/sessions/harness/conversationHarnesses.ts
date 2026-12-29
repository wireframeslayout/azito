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

/** For a harness this version does not have: any program that names the conversation. Only ever refuses. */
const UNKNOWN_PROCESSES: HarnessProcesses = {
  programName: 'program',
  isProcess: () => false,
  isCommand: () => true,
  mayBe: () => true,
  opensConversation: (argv, ids) => argv.some((arg) => [...ids].some((id) => arg.includes(id))),
};

/**
 * The programs that may have a conversation open; `name`: its harness, undefined when there is no row any more (every one
 * this version knows then).
 */
export function processesOf(name: string | undefined): readonly HarnessProcesses[] {
  if (name === undefined) return HARNESSES.map(({ processes }) => processes);
  return [findConversationHarness(name)?.processes ?? UNKNOWN_PROCESSES];
}
