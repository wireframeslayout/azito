import type { AgentDefinition, IAgentProvider, LaunchOptions, SessionStrategyDeps } from '../AgentProvider';
import type { ISessionStrategy } from '../SessionStrategy';
import type { WorkerLaunch } from '../WorkerLaunch';
import { buildCodexLaunch, buildCodexHeadlessCommand } from './launchCommand';
import { CodexSessionStrategy } from './SessionStrategy';
import { collectCodexUsage } from './UsageCollector';
import { CodexInputCatalog } from './CodexInputCatalog';
import type { IInputCatalog, InputCatalogDeps } from '../InputCatalog';

const definition: AgentDefinition = {
  type: 'codex',
  label: 'Codex',
  kind: 'cli',
  launchable: true,
  contexts: ['worker', 'subagent'],
  headlessCommand: 'codex exec',
  models: [
    { id: 'gpt-6.1-sol', label: 'GPT-6.1 Sol' },
    { id: 'gpt-6.1-terra', label: 'GPT-6.1 Terra' },
    { id: 'gpt-6-astra', label: 'GPT-6 Astra' },
    { id: 'gpt-6-sol', label: 'GPT-6 Sol' },
    { id: 'gpt-6-luna', label: 'GPT-6 Luna' },
    { id: 'gpt-5.6-sol', label: 'GPT-5.6 Sol' },
    { id: 'gpt-5.6-terra', label: 'GPT-5.6 Terra' },
    { id: 'gpt-5.6-luna', label: 'GPT-5.6 Luna' },
    { id: 'gpt-5.5', label: 'GPT-5.5' },
  ],
};

function buildLaunch(opts: LaunchOptions): WorkerLaunch {
  return buildCodexLaunch(opts);
}

function buildHeadlessCommand(model: string): string {
  return buildCodexHeadlessCommand(model);
}

function createSessionStrategy(deps: SessionStrategyDeps): ISessionStrategy {
  return new CodexSessionStrategy(deps.transportFactory, deps.localHomes);
}

function createInputCatalog(deps: InputCatalogDeps): IInputCatalog {
  return new CodexInputCatalog(deps);
}

export const codexProvider: IAgentProvider = {
  definition,
  buildLaunch,
  buildHeadlessCommand,
  createSessionStrategy,
  createInputCatalog,
  collectUsage: async () => collectCodexUsage(),
};
