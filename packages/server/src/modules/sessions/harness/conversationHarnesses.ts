import type { HarnessProcesses } from '../host/harness/HostHarness';
import { UNKNOWN_PROCESSES } from '../host/harness/hostHarnesses';
import { SessionError } from '../Session';
import { claudeHarness } from './claudeHarness';
import type { ConversationHarness, HarnessTerminal } from './ConversationHarness';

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

/** Whether this version can open a conversation of the harness in a terminal. */
export function hasTerminal(name: string): boolean {
  return findConversationHarness(name)?.terminal !== undefined;
}

/** For what opens a conversation in a terminal, or takes it back from one. */
export function terminalOf(name: string): HarnessTerminal {
  const harness = conversationHarness(name);
  if (harness.terminal) return harness.terminal;
  throw new SessionError(409, 'terminal_unsupported', `${harness.label} has no CLI: its conversations are not opened in a terminal`);
}

/**
 * The programs that may have a conversation open; `name`: its harness, undefined when there is no row any more (every one
 * this version knows then).
 */
export function processesOf(name: string | undefined): readonly HarnessProcesses[] {
  if (name === undefined) return HARNESSES.map(({ processes }) => processes);
  return [findConversationHarness(name)?.processes ?? UNKNOWN_PROCESSES];
}
