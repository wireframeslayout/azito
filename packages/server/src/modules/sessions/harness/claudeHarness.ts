import { ensureClaudeTrust } from '../../agents/claude/ensureClaudeTrust';
import { appliedSettings } from '../appliedSettings';
import { buildClaudeArgs, holdsMoreThanAllowed, launchSignature, withPermissionMode } from '../claudeArgs';
import { claudeHomeOf } from '../claudeFolder';
import { assertHarnessKnowsConversations } from '../harnessGate';
import { claudeHostHarness, claudeProcesses } from '../host/harness/claudeHostHarness';
import { replyTo } from '../requests/answers';
import { isGranted, sessionUpdates } from '../requests/permissionGrants';
import { sessionAllowance } from '../requests/sessionAllowance';
import { buildCliLaunch } from '../terminal/cliLaunch';
import type { ConversationHarness, HarnessRequests } from './ConversationHarness';

const claudeRequests: HarnessRequests = {
  replyTo,
  allowedBefore: (request, input, granted) => {
    const updates = sessionUpdates(request.suggestions);
    return isGranted(granted, updates) ? { behavior: 'allow', updatedInput: input, updatedPermissions: updates } : null;
  },
  allowance: (suggestions) => ({ canAllow: sessionUpdates(suggestions).length > 0, items: sessionAllowance(suggestions) }),
};

export const claudeHarness: ConversationHarness = {
  name: 'claude',
  label: 'Claude Code',
  processes: claudeProcesses,
  everyAgentRunsIt: true,
  terminal: {
    workerType: 'claude',
    launch: buildCliLaunch,
    folderOf: (deps, server) => deps.claudeFolder(server),
    trustFolder: ensureClaudeTrust,
  },
  host: claudeHostHarness,
  requests: claudeRequests,
  launchArgs: buildClaudeArgs,
  settings: { signature: launchSignature, withPermissionMode, applied: appliedSettings, holdsMoreThanAllowed },
  assertServerReady: assertHarnessKnowsConversations,
  records: {
    agent: 'claude',
    folderOf: (deps, server, configDir) => claudeHomeOf(deps.transportFactory, deps.claudeFolder, server, configDir),
    folderNoun: 'the Claude configuration folder',
  },
};
