import { describe, expect, it } from 'vitest';
import { runFingerprintContent } from '../workflows/snapshot/fingerprint';
import type {
  SnapshotAgentStep, SnapshotEvaluateStep, SnapshotProfile, SnapshotSkill, WorkflowRunSnapshot,
} from '../workflows/snapshot/RunSnapshotContent';
import { targetView } from '../workflows/start/previewView';
import { previewContents, repositoryView } from './previewContents';
import { hashAutomationSettings, VARIES_BY_RUN, type AutomationFingerprintSettings } from './settingsFingerprint';

/** Every field, also an optional one: one added to the target of a run stops the type check here, to be decided on. */
type DeepRequired<T> = T extends object ? { [K in keyof T]-?: DeepRequired<NonNullable<T[K]>> } : T;

const target: DeepRequired<WorkflowRunSnapshot['target']> = {
  server: {
    name: 'local', workingDirectory: '/work', branch: 'main', type: 'local', host: 'h', agentPort: 1, sshHost: 's',
    isolationIntent: false, distributeCode: false, distributionRepositoryId: 1,
  },
  branches: { base: 'main', target: 'main', work: 'w', baseCommit: 'c' },
  task: {
    title: 't', description: 'd', workingDirectory: '/work/sub', skipPr: false, selfReviewMaxAttempts: 1,
    external: { title: 't', description: 'd' },
  },
  continues: { path: '/p', branch: 'b' },
  project: { sidekickPrompt: 'p' },
  repository: { id: 1, provider: 'github', url: 'u', owner: 'o', repoName: 'r', tokenDigest: 'x' },
  secrets: { namesDigest: 'n' },
};

const agentStep: DeepRequired<SnapshotAgentStep> = {
  id: 'a', label: 'A', kind: 'agent', skill: 's', after: ['b'], confirm: false, writes: true, conversation: 'run', verify: 'push',
  when: { b: 'yes' }, profiles: ['std'], onFail: 'b', maxRetries: 1,
};
const evaluateStep: DeepRequired<SnapshotEvaluateStep> = {
  id: 'b', label: 'B', kind: 'evaluate', question: 'q', choices: ['yes'], after: ['c'], confirm: false, when: { c: 'no' },
  profiles: ['std'], onFail: 'c', maxRetries: 1,
};
const profile: DeepRequired<SnapshotProfile> = {
  harness: 'claude', model: 'm', effort: 'high', permissionMode: 'default', extraArgs: ['x'], id: 1, rev: 1,
};
const skill: DeepRequired<SnapshotSkill> = {
  layer: 'builtin', body: 'b', files: [{ path: 'scripts/a', content: 'c', executable: true, sha256: 'h' }],
};

const snapshot: WorkflowRunSnapshot = {
  format: 'steps/1',
  workflow: { name: 'flow', layer: 'builtin', version: 'v', label: 'Flow' },
  steps: [agentStep, evaluateStep],
  profiles: { std: profile },
  skills: { s: skill },
  modules: { m: 'text' },
  target,
};

const automation: AutomationFingerprintSettings = {
  trigger: { kind: 'issue' },
  target: {
    kind: 'issues', repositoryId: 1, labels: ['a'],
    allowedAuthors: [{ provider: 'github', host: 'github.com', userId: 7, kind: 'user', login: 'u' }],
  },
  maxParallel: 1,
  issueRepository: { id: 1, provider: 'github', url: 'u', owner: 'o', repoName: 'r', tokenDigest: 'x' },
};

type Path = string[];

function leaves(value: unknown, at: Path = []): Path[] {
  if (value === null || typeof value !== 'object') return [at];
  return Object.entries(value).flatMap(([key, child]) => leaves(child, [...at, key]));
}

/** A copy with one value changed. `runFingerprintContent` shares nothing that is written here. */
function changed<T>(value: T, path: Path): T {
  const copy = structuredClone(value);
  let holder = copy as Record<string, unknown>;
  for (const key of path.slice(0, -1)) holder = holder[key] as Record<string, unknown>;
  const last = path[path.length - 1];
  const before = holder[last];
  holder[last] = typeof before === 'number' ? before + 1 : typeof before === 'boolean' ? !before : `${before}-changed`;
  return copy;
}

describe('hashAutomationSettings', () => {
  const base = hashAutomationSettings(snapshot, automation);

  it('changes with everything a run is made of, but what differs from run to run', () => {
    const paths = leaves(runFingerprintContent(snapshot)).filter((path) => path[0] !== 'format');
    const unchanged = paths.filter((path) => hashAutomationSettings(changed(snapshot, path), automation) === base);
    expect(unchanged.map((path) => path.join('.')).sort()).toEqual([
      'target.branches.baseCommit', 'target.branches.work', 'target.task.description', 'target.task.external.description', 'target.task.external.title',
      'target.task.title',
    ]);
    expect(VARIES_BY_RUN).toEqual([
      'target.task.title', 'target.task.description', 'target.task.external', 'target.branches.work', 'target.branches.baseCommit',
    ]);
    expect(paths.map((path) => path.join('.')).filter((path) => path.startsWith('target.'))).toEqual([
      'target.server.name', 'target.server.workingDirectory', 'target.server.branch', 'target.server.type', 'target.server.host',
      'target.server.agentPort', 'target.server.sshHost', 'target.server.isolationIntent', 'target.server.distributeCode',
      'target.server.distributionRepositoryId', 'target.branches.base', 'target.branches.target', 'target.branches.work', 'target.branches.baseCommit',
      'target.task.title', 'target.task.description', 'target.task.workingDirectory', 'target.task.skipPr',
      'target.task.selfReviewMaxAttempts', 'target.task.external.title', 'target.task.external.description',
      'target.continues.path', 'target.continues.branch', 'target.project.sidekickPrompt', 'target.repository.id',
      'target.repository.provider', 'target.repository.url', 'target.repository.owner', 'target.repository.repoName',
      'target.repository.tokenDigest', 'target.secrets.namesDigest',
    ]);
  });

  const nameOfAuthor = 'target.allowedAuthors.0.login';

  it('changes with everything of the automation itself, but the name an author is shown by', () => {
    for (const path of leaves(automation).filter((leaf) => leaf.join('.') !== nameOfAuthor)) {
      expect([path.join('.'), hashAutomationSettings(snapshot, changed(automation, path)) === base]).toEqual([path.join('.'), false]);
    }
  });

  it('does not change with the name an allowed author is shown by, and changes with who is allowed', () => {
    expect(hashAutomationSettings(snapshot, changed(automation, nameOfAuthor.split('.')))).toBe(base);
    const none = { ...automation, target: { ...automation.target, allowedAuthors: [] } };
    expect(hashAutomationSettings(snapshot, none)).not.toBe(base);
  });

  it('changes with the layer the workflow comes from', () => {
    const moved = { ...snapshot, workflow: { ...snapshot.workflow, layer: 'project' as const } };
    expect(hashAutomationSettings(moved, automation)).not.toBe(base);
  });

  it('does not change what it is given', () => {
    hashAutomationSettings(snapshot, automation);
    expect(snapshot.target.task.title).toBe('t');
  });
});

/** What the fingerprint holds and the preview does not show, and why. */
const NOT_SHOWN: Record<string, string> = {
  format: 'the form of the snapshot, the same for every run of this version',
  'profiles.std.extraArgs.0': 'may hold a key: only how many there are is shown',
  'target.secrets.namesDigest': 'shown as the names it is made of',
  'target.continues.path': 'a run of an automation makes its own worktree and continues none',
  'target.continues.branch': 'a run of an automation makes its own worktree and continues none',
};

describe('the preview of what the fingerprint is made of', () => {
  const shown = (of: WorkflowRunSnapshot) => JSON.stringify({ contents: previewContents(of, ['TOKEN']), target: targetView(of.target, null) });

  it('changes with everything of a run that the fingerprint changes with, but what is listed with a reason', () => {
    const hidden = leaves(runFingerprintContent(snapshot))
      .filter((path) => !VARIES_BY_RUN.some((excluded) => `${path.join('.')}.`.startsWith(`${excluded}.`)))
      .filter((path) => shown(changed(snapshot, path)) === shown(snapshot))
      .map((path) => path.join('.'));
    expect(hidden.sort()).toEqual(Object.keys(NOT_SHOWN).sort());
  });

  it('shows everything of the repository whose issues are read', () => {
    const repository = automation.issueRepository!;
    for (const path of leaves(repository)) {
      expect([path.join('.'), repositoryView(changed(repository, path))]).not.toEqual([path.join('.'), repositoryView(repository)]);
    }
  });
});
