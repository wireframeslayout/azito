import type { WorkflowRunPreview } from '@azito/contract';
import { sanitizeDiscoveredRemoteUrl } from '../../../shared/sanitizeDiscoveredRemoteUrl';
import type { RunSnapshotSources } from '../snapshot/buildRunSnapshot';
import type { RunTarget } from '../snapshot/RunSnapshotContent';
import { writesFiles } from '../steps/stepKinds';
import { stepKindRule } from '../stepKindRules';
import type { LoadedWorkflow } from '../WorkflowLoader';

/** The steps as they are shown: of the definition, so that they are there also when the run cannot be started. */
export function stepViews(
  { workflow }: LoadedWorkflow, defaultProfile: string, sources: Pick<RunSnapshotSources, 'profile'>,
): WorkflowRunPreview['steps'] {
  return workflow.steps.map((step) => {
    const rule = stepKindRule(step.kind)!;
    const content = rule.toSnapshot(step, defaultProfile);
    return {
      id: content.id,
      label: content.label,
      kind: content.kind ?? 'agent',
      after: content.after,
      when: content.when,
      skill: rule.skillName(step),
      ...(content.kind === 'evaluate' && { question: content.question, choices: content.choices }),
      // Its extra arguments are never shown: they are not to hold keys, and may.
      profiles: rule.profileNames(step, defaultProfile).map((name) => {
        const profile = sources.profile(name);
        return {
          name,
          harness: profile?.harness ?? null,
          model: profile?.model ?? null,
          effort: profile?.effort ?? null,
          permissionMode: profile?.permissionMode ?? null,
        };
      }),
      writes: writesFiles(content),
      confirm: content.confirm,
      conversation: rule.conversation(step),
      onFail: content.onFail,
      maxRetries: content.maxRetries,
    };
  });
}

export function targetView(target: RunTarget, uncommittedFiles: number | null): WorkflowRunPreview['target'] {
  const { repository, continues } = target;
  return {
    serverName: target.server.name,
    workingDirectory: target.task.workingDirectory ?? target.server.workingDirectory,
    baseBranch: target.branches.base,
    targetBranch: target.branches.target || null,
    workBranch: target.branches.work || null,
    skipPr: target.task.skipPr,
    continues: continues && uncommittedFiles !== null ? { ...continues, uncommittedFiles } : null,
    repository: repository && {
      provider: repository.provider,
      url: sanitizeDiscoveredRemoteUrl(repository.url),
      owner: repository.owner,
      repoName: repository.repoName,
    },
  };
}
