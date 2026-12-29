import { SessionError } from '../../Session';
import { claudeHostHarness } from './claudeHostHarness';
import type { HarnessProcesses, HostHarness } from './HostHarness';

/** The programs this machine starts them with; a hub never names them. */
export interface HarnessCommands {
  claude: string[];
}

const HARNESSES: ReadonlyMap<string, (commands: HarnessCommands) => HostHarness> = new Map([
  ['claude', (commands: HarnessCommands) => claudeHostHarness(commands.claude)],
]);

/** The harness of that name; null for one this version does not have. */
export function findHostHarness(name: string, commands: HarnessCommands): HostHarness | null {
  return HARNESSES.get(name)?.(commands) ?? null;
}

/** For what would start or end one: refused for a harness this version does not have, never run as another. */
export function hostHarness(name: string, commands: HarnessCommands): HostHarness {
  const harness = findHostHarness(name, commands);
  if (harness) return harness;
  throw new SessionError(409, 'harness_unsupported', `This agent cannot run conversations of the harness "${name}"`);
}

/** For a harness this version does not have: any program that names the conversation. Only ever refuses. */
export const UNKNOWN_PROCESSES: HarnessProcesses = {
  programName: 'program',
  isProcess: () => false,
  isCommand: () => true,
  mayBe: () => true,
  opensConversation: (argv, ids) => argv.some((arg) => [...ids].some((id) => arg.includes(id))),
};
