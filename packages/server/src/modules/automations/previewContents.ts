import type { AutomationPreviewView } from '@azito/contract';
import { sanitizeDiscoveredRemoteUrl } from '../../shared/sanitizeDiscoveredRemoteUrl';
import type { RepositoryIdentity } from '../tasks/execution/targetDigests';
import type { WorkflowRunSnapshot } from '../workflows/snapshot/RunSnapshotContent';

type Contents = NonNullable<AutomationPreviewView['contents']>;

/** Enough of the token's digest to see that the key was replaced. */
const TOKEN_SUMMARY_CHARS = 12;

export function repositoryView({ id, provider, url, owner, repoName, tokenDigest }: RepositoryIdentity): NonNullable<Contents['repository']> {
  return { id, provider, url: sanitizeDiscoveredRemoteUrl(url), owner, repoName, tokenSummary: tokenDigest.slice(0, TOKEN_SUMMARY_CHARS) };
}

/**
 * What a person approves along with the fingerprint, made from the snapshot the fingerprint is made of: whatever changes
 * the one is to be seen here or in the rest of the preview (`settingsFingerprint.test.ts` holds that). The values of a
 * profile's extra arguments and of secrets are never in it.
 */
export function previewContents(snapshot: WorkflowRunSnapshot, secretNames: string[]): Contents {
  const { workflow, target } = snapshot;
  return {
    workflow: { name: workflow.name, label: workflow.label, layer: workflow.layer },
    steps: snapshot.steps.map((step) => ({ ...step })),
    skills: Object.entries(snapshot.skills).map(([name, skill]) => ({
      name,
      layer: skill.layer,
      body: skill.body,
      files: skill.files.map(({ path, content, executable, sha256 }) => ({ path, bytes: Buffer.byteLength(content, 'utf8'), sha256, executable })),
    })),
    modules: Object.entries(snapshot.modules).map(([name, body]) => ({ name, body })),
    profiles: Object.entries(snapshot.profiles).map(([name, { harness, model, effort, permissionMode, extraArgs }]) => (
      { name, harness, model, effort, permissionMode, extraArgsCount: extraArgs.length }
    )),
    projectInstructions: target.project.sidekickPrompt,
    secretNames,
    server: { ...target.server },
    selfReviewMaxAttempts: target.task.selfReviewMaxAttempts,
    repository: target.repository && repositoryView(target.repository),
  };
}
