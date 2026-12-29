import { localAgentHomesFromEnv } from '../../../agents/agentHomes';
import { isClaudeCommand, isClaudeProcess, opensConversation } from '../commandLine';
import { buildClaudeEnv } from '../runnerEnv';
import type { HarnessProcesses, HostHarness } from './HostHarness';

export const claudeProcesses: HarnessProcesses = {
  programName: 'claude',
  isProcess: isClaudeProcess,
  isCommand: isClaudeCommand,
  // It is `node` when installed with npm.
  mayBe: ({ name }) => /^(claude|node)(\.exe)?$/i.test(name),
  opensConversation,
};

export function claudeHostHarness(command: string[]): HostHarness {
  return {
    ...claudeProcesses, name: 'claude', command, env: buildClaudeEnv,
    configDir: (source) => localAgentHomesFromEnv(source).claudeConfigDir,
    toolsArgs: (configFile) => ['--mcp-config', configFile],
  };
}
