import type { AgentDefinition, IAgentProvider, LaunchOptions, SessionStrategyDeps } from '../AgentProvider';
import type { ISessionStrategy } from '../SessionStrategy';
import type { WorkerLaunch } from '../WorkerLaunch';
import { buildClaudeLaunch, buildClaudeHeadlessCommand } from './launchCommand';
import { ClaudeSessionStrategy } from './SessionStrategy';
import { collectClaudeUsage } from './UsageCollector';
import { ClaudeInputCatalog } from './ClaudeInputCatalog';
import type { IInputCatalog, InputCatalogDeps } from '../InputCatalog';

const definition: AgentDefinition = {
  type: 'claude',
  label: 'Claude Code',
  kind: 'cli',
  launchable: true,
  contexts: ['worker', 'subagent'],
  headlessCommand: 'claude -p',
  models: [
    { id: 'opus', label: 'Opus (latest)' },
    { id: 'sonnet', label: 'Sonnet (latest)' },
    { id: 'haiku', label: 'Haiku (latest)' },
    { id: 'fable', label: 'Fable (latest)' },

    { id: 'claude-opus-5-5', label: 'Opus 5.5' },
    { id: 'claude-opus-5-5[1m]', label: 'Opus 5.5 — 1M ctx' },
    { id: 'claude-fable-5-2', label: 'Fable 5.2 — 1M ctx' },
    { id: 'claude-fable-5-1', label: 'Fable 5.1' },
    { id: 'claude-fable-5-1[1m]', label: 'Fable 5.1 — 1M ctx' },
    { id: 'claude-sonnet-5-5', label: 'Sonnet 5.5' },
    { id: 'claude-sonnet-5-5[1m]', label: 'Sonnet 5.5 — 1M ctx' },
    { id: 'claude-haiku-5-5', label: 'Haiku 5.5 — 1M ctx' },

    { id: 'claude-opus-5', label: 'Opus 5 — 200K ctx' },
    { id: 'claude-opus-5[1m]', label: 'Opus 5 — 1M ctx' },
    { id: 'claude-fable-5', label: 'Fable 5 — 1M ctx' },
    { id: 'claude-opus-4-8', label: 'Opus 4.8 — 1M ctx' },
    { id: 'claude-sonnet-5', label: 'Sonnet 5 — 1M ctx' },

    { id: 'claude-opus-4-7', label: 'Opus 4.7 — 1M ctx' },
    { id: 'claude-opus-4-6', label: 'Opus 4.6 — 200K ctx' },
    { id: 'claude-opus-4-6[1m]', label: 'Opus 4.6 — 1M ctx' },
    { id: 'claude-sonnet-4-6', label: 'Sonnet 4.6 — 200K ctx' },
    { id: 'claude-sonnet-4-6[1m]', label: 'Sonnet 4.6 — 1M ctx' },

    { id: 'claude-sonnet-4-5-20250514', label: 'Sonnet 4.5 — 200K ctx' },
    { id: 'claude-haiku-4-5-20251001', label: 'Haiku 4.5 — 200K ctx' },
  ],
};

function buildLaunch(opts: LaunchOptions): WorkerLaunch {
  return buildClaudeLaunch(opts);
}

function buildHeadlessCommand(model: string): string {
  return buildClaudeHeadlessCommand(model);
}

function createSessionStrategy(deps: SessionStrategyDeps): ISessionStrategy {
  return new ClaudeSessionStrategy(deps.transportFactory, deps.localHomes, deps.isReservedConversation);
}

function createInputCatalog(deps: InputCatalogDeps): IInputCatalog {
  return new ClaudeInputCatalog(deps);
}

export const claudeProvider: IAgentProvider = {
  definition,
  buildLaunch,
  buildHeadlessCommand,
  createSessionStrategy,
  createInputCatalog,
  collectUsage: async () => collectClaudeUsage(),
};
