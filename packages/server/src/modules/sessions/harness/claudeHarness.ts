import { appliedSettings } from '../appliedSettings';
import { buildClaudeArgs, launchSignature, withPermissionMode } from '../claudeArgs';
import { claudeHomeOf } from '../claudeFolder';
import { assertHarnessKnowsConversations } from '../harnessGate';
import { claudeHostHarness, claudeProcesses } from '../host/harness/claudeHostHarness';
import type { ConversationHarness } from './ConversationHarness';

export const claudeHarness: ConversationHarness = {
  name: 'claude',
  label: 'Claude Code',
  processes: claudeProcesses,
  host: claudeHostHarness,
  launchArgs: buildClaudeArgs,
  settings: { signature: launchSignature, withPermissionMode, applied: appliedSettings },
  assertServerReady: assertHarnessKnowsConversations,
  records: {
    agent: 'claude',
    folderOf: (deps, server, configDir) => claudeHomeOf(deps.transportFactory, deps.claudeFolder, server, configDir),
    folderNoun: 'the Claude configuration folder',
  },
};
