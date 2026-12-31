import type { SqliteExecutionProfileRepository } from '../../profiles/SqliteExecutionProfileRepository';
import { loadPromptModules } from '../../prompt/PromptModuleLoader';
import type { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import type { RunSnapshotSources } from '../snapshot/snapshotSourceTypes';
import type { WorkflowLoader } from '../WorkflowLoader';

export interface SnapshotSourceDeps {
  workflowLoader: WorkflowLoader;
  profiles: Pick<SqliteExecutionProfileRepository, 'findByName'>;
  sidekickLoader: SidekickPackageLoader;
}

/** What a run snapshot is built from, as it is on the hub now. */
export function snapshotSources({ workflowLoader, profiles, sidekickLoader }: SnapshotSourceDeps): RunSnapshotSources {
  return {
    workflow: (name, projectId) => workflowLoader.get(name, projectId ?? undefined),
    profile: (name) => profiles.findByName(name),
    skill: (name) => {
      const found = sidekickLoader.findByName(name);
      return found ? { kind: 'found', layer: found.layer, body: found.body, dir: found.dir } : { kind: 'not_found' };
    },
    module: (name) => {
      const modules: Record<string, string> = { ...loadPromptModules() };
      return Object.hasOwn(modules, name) ? modules[name] : null;
    },
  };
}
