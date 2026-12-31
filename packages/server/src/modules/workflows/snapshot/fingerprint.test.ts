import { createHash } from 'crypto';
import { describe, expect, it } from 'vitest';
import { buildExecutionSnapshot } from '../../tasks/execution/ExecutionSnapshot';
import type { ResolvedExecutionManifest } from '../../tasks/execution/ExecutionManifest';

function legacyManifest(): ResolvedExecutionManifest {
  return {
    unit: null,
    server: {
      name: null,
      workingDirectory: null,
      branch: null,
      type: null,
      host: null,
      agentPort: null,
      sshHost: null,
      isolationIntent: false,
      distributeCode: false,
      distributionRepositoryId: null,
    },
    branches: { base: null, target: '', work: '' },
    task: {
      title: 'legacy',
      description: '',
      workingDirectory: null,
      skipPr: false,
      selfReviewMaxAttempts: null,
    },
    subagent: { review: null, implement: null },
    project: { sidekickPrompt: null },
    repository: null,
    secrets: { namesDigest: 'a'.repeat(64) },
    sidekicks: [],
    phases: [],
    respawn: null,
  };
}
import { canonicalJson, hashRunSnapshot, parseRunSnapshot } from './fingerprint';
import type { RunTarget, SnapshotAgentStep, SnapshotProfile, SnapshotStep, WorkflowRunSnapshot } from './RunSnapshotContent';

type AgentSnapshot = WorkflowRunSnapshot & { steps: SnapshotAgentStep[] };

function makeProfile(overrides: Partial<SnapshotProfile> = {}): SnapshotProfile {
  return {
    harness: 'claude',
    model: 'claude-sonnet-5-6',
    effort: 'medium',
    permissionMode: 'bypassPermissions',
    extraArgs: ['--settings', '/tmp/s.json'],
    id: 1,
    rev: 1,
    ...overrides,
  };
}

function makeTarget(): RunTarget {
  return {
    server: {
      name: 'local',
      workingDirectory: '/work',
      branch: 'main',
      type: 'local',
      host: '127.0.0.1',
      agentPort: 3002,
      sshHost: null,
      isolationIntent: false,
      distributeCode: false,
      distributionRepositoryId: null,
    },
    branches: { base: 'main', target: 'main', work: 'task/1' },
    task: {
      title: 'Title',
      description: 'Description',
      workingDirectory: null,
      skipPr: false,
      selfReviewMaxAttempts: null,
    },
    project: { sidekickPrompt: null },
    repository: {
      id: 1,
      provider: 'github',
      url: 'https://example.test/repo.git',
      owner: 'owner',
      repoName: 'repo',
      tokenDigest: 'a'.repeat(64),
    },
    secrets: { namesDigest: 'b'.repeat(64) },
  };
}

function makeSnapshot(): AgentSnapshot {
  const script = '#!/bin/sh\necho hi\n';
  return {
    format: 'steps/1',
    workflow: { name: 'dev-standard', layer: 'builtin', version: 'v1', label: '開発の標準' },
    steps: [
      {
        id: 'plan',
        label: '計画',
        skill: 'planning-default',
        after: [],
        confirm: true,
        writes: false,
        conversation: 'run',
        profiles: ['default'],
      },
      {
        id: 'implement',
        label: '実装',
        skill: 'implementing-default',
        after: ['plan'],
        confirm: false,
        writes: true,
        conversation: 'run',
        profiles: ['default'],
        onFail: 'plan',
        maxRetries: 2,
      },
      {
        id: 'review',
        label: 'レビュー',
        skill: 'planning-default',
        after: ['implement'],
        confirm: false,
        writes: false,
        conversation: 'new',
        profiles: ['review'],
      },
    ],
    profiles: {
      default: makeProfile(),
      review: makeProfile({ harness: 'codex', id: 2, rev: 4 }),
    },
    skills: {
      'planning-default': { layer: 'builtin', body: 'Plan', files: [] },
      'implementing-default': {
        layer: 'builtin',
        body: 'Implement',
        files: [{
          path: 'scripts/run.sh',
          content: script,
          executable: true,
          sha256: createHash('sha256').update(script).digest('hex'),
        }],
      },
    },
    modules: {},
    target: makeTarget(),
  };
}

function mutated(edit: (snapshot: AgentSnapshot) => void): string {
  const snapshot = makeSnapshot();
  edit(snapshot);
  return hashRunSnapshot(snapshot);
}

/** A stored snapshot without `baseCommit`, as an earlier version wrote it. Never edited: runs under way hold such rows. */
const STORED_WITHOUT_BASE_COMMIT = '{"format":"steps/1","workflow":{"name":"flow","layer":"builtin","version":"v1","label":"Flow"},"steps":[{"id":"plan","label":"Plan","after":[],"confirm":true,"profiles":["std"],"skill":"impl","writes":false,"conversation":"run"},{"id":"judge","kind":"evaluate","label":"Judge","after":["plan"],"confirm":false,"profiles":["std"],"question":"Which?","choices":["yes","no"]},{"id":"fix","label":"Fix","after":["judge"],"confirm":false,"when":{"judge":"yes"},"profiles":["std"],"skill":"impl","writes":true,"conversation":"run"}],"profiles":{"std":{"harness":"claude","model":null,"effort":null,"permissionMode":"bypassPermissions","extraArgs":[],"id":1,"rev":1}},"skills":{"impl":{"layer":"builtin","body":"Do {{task.description}}","files":[]}},"modules":{},"target":{"server":{"name":"local","workingDirectory":"/work","branch":null,"type":"local","host":null,"agentPort":null,"sshHost":null,"isolationIntent":false,"distributeCode":false,"distributionRepositoryId":null},"branches":{"base":"main","target":"","work":""},"task":{"title":"Title","description":"Request","workingDirectory":null,"skipPr":false,"selfReviewMaxAttempts":null},"project":{"sidekickPrompt":null},"repository":null,"secrets":{"namesDigest":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}}';

/** The same as the code before the `threads` step stored it (made with that code). Never edited. */
const STORED_AS_WRITTEN = '{"format":"steps/1","workflow":{"name":"flow","layer":"builtin","version":"v1","label":"Flow"},"steps":[{"id":"plan","label":"Plan","after":[],"confirm":true,"skill":"impl","writes":false,"conversation":"run","profiles":["std"]},{"id":"judge","kind":"evaluate","label":"Judge","after":["plan"],"confirm":false,"question":"Which?","choices":["yes","no"],"profiles":["std"]},{"id":"fix","label":"Fix","after":["judge"],"confirm":false,"when":{"judge":"yes"},"skill":"impl","writes":true,"conversation":"run","profiles":["std"]}],"profiles":{"std":{"harness":"claude","model":null,"effort":null,"permissionMode":"bypassPermissions","extraArgs":[],"id":1,"rev":1}},"skills":{"impl":{"layer":"builtin","body":"Do {{task.description}}","files":[]}},"modules":{},"target":{"server":{"name":"local","workingDirectory":"/work","branch":null,"type":"local","host":null,"agentPort":null,"sshHost":null,"isolationIntent":false,"distributeCode":false,"distributionRepositoryId":null},"branches":{"base":"main","target":"","work":""},"task":{"title":"Title","description":"Request","workingDirectory":null,"skipPr":false,"selfReviewMaxAttempts":null},"project":{"sidekickPrompt":null},"repository":null,"secrets":{"namesDigest":"bbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbbb"}}}';

describe('canonicalJson', () => {
  it('sorts object keys at every depth and preserves array order', () => {
    expect(canonicalJson({ b: 1, a: { d: 2, c: 3 } })).toBe(canonicalJson({ a: { c: 3, d: 2 }, b: 1 }));
    expect(canonicalJson([2, 1])).not.toBe(canonicalJson([1, 2]));
    expect(canonicalJson({ b: undefined, a: null })).toBe('{"a":null}');
    expect(canonicalJson([{ b: 1, a: 2 }])).toBe('[{"a":2,"b":1}]');
  });
});

describe('hashRunSnapshot', () => {
  it('preserves the previous-version steps/1 snapshot fingerprint', () => {
    expect(hashRunSnapshot(makeSnapshot())).toBe('b0ec7934725c16bd722facee28537996cbaa86b974cb21c89655fd1c048028ed');
  });
  it('reads a stored snapshot without a base commit with the same content and fingerprint', () => {
    const read = parseRunSnapshot(STORED_WITHOUT_BASE_COMMIT);
    expect(read).toEqual(JSON.parse(STORED_WITHOUT_BASE_COMMIT));
    expect(read.target.branches).not.toHaveProperty('baseCommit');
    expect(hashRunSnapshot(read)).toBe('801f027f1b2ab3b3824310ace3c545b58b291137d2b67b0532510e97208d15cc');
  });
  it('stores a snapshot without a batch as the very text it did, whatever the order of what it is read from', () => {
    const reversed = JSON.stringify(Object.fromEntries(Object.entries(JSON.parse(STORED_AS_WRITTEN)).reverse()));
    expect(JSON.stringify(parseRunSnapshot(STORED_AS_WRITTEN))).toBe(STORED_AS_WRITTEN);
    expect(JSON.stringify(parseRunSnapshot(reversed))).toBe(STORED_AS_WRITTEN);
  });
  it('takes only a full commit number as a base commit, and holds it in the fingerprint', () => {
    const withCommit = (baseCommit: string): string => {
      const stored = JSON.parse(STORED_WITHOUT_BASE_COMMIT);
      stored.target.branches.baseCommit = baseCommit;
      return JSON.stringify(stored);
    };
    for (const commit of ['a'.repeat(40), 'b'.repeat(64)]) {
      const read = parseRunSnapshot(withCommit(commit));
      expect(read.target.branches.baseCommit).toBe(commit);
      expect(hashRunSnapshot(read)).not.toBe(hashRunSnapshot(parseRunSnapshot(STORED_WITHOUT_BASE_COMMIT)));
    }
    for (const commit of ['main', 'a'.repeat(39), 'a'.repeat(41), 'A'.repeat(40), '']) {
      expect(() => parseRunSnapshot(withCommit(commit))).toThrow('target.branches.baseCommit');
    }
  });
  it('is deterministic and changes when any content field changes', () => {
    const base = makeSnapshot();
    expect(hashRunSnapshot(base)).toBe(hashRunSnapshot(makeSnapshot()));
    expect(hashRunSnapshot(base)).toMatch(/^[0-9a-f]{64}$/);

    const changes: Array<[string, (s: WorkflowRunSnapshot) => void]> = [
      ['step order', (s) => { s.steps.reverse(); }],
      ['step label', (s) => { s.steps[0].label = '計画 changed'; }],
      ['step connection', (s) => { s.steps[1].after = []; }],
      ['step profiles', (s) => { s.steps[0].profiles = ['review']; }],
      ['skill body', (s) => { s.skills['planning-default'].body = 'Plan changed'; }],
      ['script one character', (s) => { s.skills['implementing-default'].files[0].content += ' '; }],
      ['skill file sha', (s) => { s.skills['implementing-default'].files[0].sha256 = 'c'.repeat(64); }],
      ['skill file executable', (s) => { s.skills['implementing-default'].files[0].executable = false; }],
      ['profile harness', (s) => { s.profiles.default.harness = 'codex'; }],
      ['profile model', (s) => { s.profiles.default.model = 'other-model'; }],
      ['profile effort', (s) => { s.profiles.default.effort = 'high'; }],
      ['profile permissionMode', (s) => { s.profiles.default.permissionMode = 'default'; }],
      ['profile extraArgs', (s) => { s.profiles.default.extraArgs = ['--other']; }],
      ['workflow name', (s) => { s.workflow.name = 'other'; }],
      ['workflow label', (s) => { s.workflow.label = 'Other'; }],
      ['branch base', (s) => { s.target.branches.base = 'develop'; }],
      ['branch target', (s) => { s.target.branches.target = 'develop'; }],
      ['branch work', (s) => { s.target.branches.work = 'task/2'; }],
      ['request text', (s) => { s.target.task.description = 'Changed request'; }],
      ['task title', (s) => { s.target.task.title = 'Other'; }],
      ['server host', (s) => { s.target.server.host = '10.0.0.2'; }],
      ['server working directory', (s) => { s.target.server.workingDirectory = '/other'; }],
      ['repository url', (s) => { s.target.repository = { ...s.target.repository!, url: 'https://example.test/other.git' }; }],
      ['secret names digest', (s) => { s.target.secrets.namesDigest = 'd'.repeat(64); }],
      ['project sidekick prompt', (s) => { s.target.project.sidekickPrompt = 'extra'; }],
      ['module content', (s) => { s.modules.guide = 'body'; }],
    ];
    const hashes = new Map<string, string>([['base', hashRunSnapshot(base)]]);
    for (const [name, edit] of changes) {
      const hash = mutated(edit);
      expect(hash, name).not.toBe(hashes.get('base'));
      expect(hashes.has(hash), `${name} collided with ${hashes.get(hash)}`).toBe(false);
      hashes.set(hash, name);
    }
  });

  it('ignores where the workflow and skill were placed and profile id/rev', () => {
    const base = hashRunSnapshot(makeSnapshot());
    const snapshot = makeSnapshot();
    snapshot.workflow.layer = 'project';
    snapshot.workflow.version = 'v2';
    snapshot.skills['planning-default'].layer = 'user';
    snapshot.skills['implementing-default'].layer = 'user';
    snapshot.profiles.default.id = 99;
    snapshot.profiles.default.rev = 42;
    snapshot.profiles.review.id = 100;
    snapshot.profiles.review.rev = 43;
    expect(hashRunSnapshot(snapshot)).toBe(base);
  });
});

describe('parseRunSnapshot', () => {
  it('round-trips a snapshot and yields the same fingerprint', () => {
    const snapshot = makeSnapshot();
    const parsed = parseRunSnapshot(JSON.stringify(snapshot));
    expect(parsed).toEqual(snapshot);
    expect(hashRunSnapshot(parsed)).toBe(hashRunSnapshot(snapshot));
  });

  it('accepts optional step fields and step references', () => {
    const snapshot = makeSnapshot();
    snapshot.steps[0].onFail = undefined as never;
    const parsed = parseRunSnapshot(JSON.stringify(snapshot));
    expect(parsed.steps[1]).toMatchObject({ onFail: 'plan', maxRetries: 2 });
  });

  it('treats an explicit agent kind like the omitted default', () => {
    const snapshot = makeSnapshot();
    const without = hashRunSnapshot(snapshot);
    snapshot.steps[0].kind = 'agent';
    expect(hashRunSnapshot(snapshot)).toBe(without);
    expect(parseRunSnapshot(JSON.stringify(snapshot)).steps[0].kind).toBe('agent');
  });

  it('accepts an unknown kind only when its fields have the understood shape', () => {
    const snapshot = makeSnapshot();
    snapshot.steps[0].kind = 'future' as 'agent';
    delete (snapshot.steps[0] as Partial<SnapshotAgentStep>).skill;
    expect(parseRunSnapshot(JSON.stringify(snapshot)).steps[0].kind).toBe('future');
    const malformed = makeSnapshot();
    malformed.steps[0].kind = 'future' as 'agent';
    (malformed.steps[0] as SnapshotStep & { opaque?: boolean }).opaque = true;
    expect(() => parseRunSnapshot(JSON.stringify(malformed))).toThrow(/opaque/);
  });

  it('rejects other formats, malformed JSON, wrong shapes and unknown keys', () => {
    const snapshot = makeSnapshot();
    expect(() => parseRunSnapshot('{')).toThrow(/not valid JSON/);
    expect(() => parseRunSnapshot('[]')).toThrow(/JSON object/);
    expect(() => parseRunSnapshot(JSON.stringify({ ...snapshot, format: 'steps/2' }))).toThrow(/unsupported format/);
    expect(() => parseRunSnapshot(JSON.stringify({ ...snapshot, format: undefined }))).toThrow(/format/);
    expect(() => parseRunSnapshot(JSON.stringify({ ...snapshot, extra: true }))).toThrow(/\(root\)/);
    expect(() => parseRunSnapshot(JSON.stringify({ ...snapshot, steps: [] }))).toThrow(/steps/);
    expect(() => parseRunSnapshot(JSON.stringify({ ...snapshot, profiles: { ...snapshot.profiles, default: { ...snapshot.profiles.default, harness: 'generic' } } }))).toThrow(/harness/);
  });

  it('rejects the legacy execution manifest snapshot format', () => {
    const legacy = buildExecutionSnapshot(legacyManifest(), null, { findByName: () => null });
    expect(JSON.parse(legacy.content)).toHaveProperty('manifest');
    expect(JSON.parse(legacy.content)).not.toHaveProperty('format');
    expect(() => parseRunSnapshot(legacy.content)).toThrow(/legacy execution manifest/);
  });

  it('rejects broken references to profiles, skills, after, onFail and modules', () => {
    const missingProfile = makeSnapshot();
    missingProfile.steps[0].profiles = ['absent'];
    expect(() => parseRunSnapshot(JSON.stringify(missingProfile))).toThrow(/profile "absent"/);

    const missingSkill = makeSnapshot();
    missingSkill.steps[0].skill = 'absent-skill';
    expect(() => parseRunSnapshot(JSON.stringify(missingSkill))).toThrow(/skill "absent-skill"/);

    const missingAfter = makeSnapshot();
    missingAfter.steps[1].after = ['absent-step'];
    expect(() => parseRunSnapshot(JSON.stringify(missingAfter))).toThrow(/absent-step".*written above/);

    const missingOnFail = makeSnapshot();
    missingOnFail.steps[1].onFail = 'absent-step';
    expect(() => parseRunSnapshot(JSON.stringify(missingOnFail))).toThrow(/absent-step".*not an earlier step/);

    const missingModule = makeSnapshot();
    missingModule.skills['planning-default'].body = 'Use {{module.absentModule}}';
    expect(() => parseRunSnapshot(JSON.stringify(missingModule))).toThrow(/module "absentModule"/);
  });

  it('rejects a skill file whose sha256 does not match its content', () => {
    const snapshot = makeSnapshot();
    snapshot.skills['implementing-default'].files[0].content = 'changed content';
    expect(() => parseRunSnapshot(JSON.stringify(snapshot))).toThrow(/sha256 does not match/);
  });

  it('does not echo extra argument values in parse errors', () => {
    const snapshot = makeSnapshot();
    snapshot.profiles.default.extraArgs = ['--api-key=sk-SENTINEL-PARSE-VALUE'];
    snapshot.profiles.default.harness = 'generic' as never;
    let message = '';
    try {
      parseRunSnapshot(JSON.stringify(snapshot));
    } catch (err) {
      message = (err as Error).message;
    }
    expect(message).not.toBe('');
    expect(message).not.toContain('sk-SENTINEL-PARSE-VALUE');

    const badArgs = makeSnapshot();
    badArgs.profiles.default.extraArgs = [{ '--api-key': 'sk-SENTINEL-PARSE-VALUE' } as never];
    expect(() => parseRunSnapshot(JSON.stringify(badArgs))).toThrow(/extraArgs\.0/);
    try {
      parseRunSnapshot(JSON.stringify(badArgs));
    } catch (err) {
      expect((err as Error).message).not.toContain('sk-SENTINEL-PARSE-VALUE');
    }
    expect(hashRunSnapshot(makeSnapshot())).not.toContain('sk-SENTINEL-PARSE-VALUE');
  });

  it('rejects skill file paths outside scripts/ and references/, bad segments and duplicates', () => {
    const invalidPaths = [
      '/scripts/a.sh',
      '../scripts/a.sh',
      'scripts/../a.sh',
      'scripts//a.sh',
      'scripts/',
      'scripts\\a.sh',
      'other/a.sh',
      'scripts',
      './scripts/a.sh',
      'C:/scripts/a.sh',
    ];
    for (const filePath of invalidPaths) {
      const snapshot = makeSnapshot();
      snapshot.skills['implementing-default'].files[0].path = filePath;
      expect(() => parseRunSnapshot(JSON.stringify(snapshot)), filePath).toThrow(/invalid file path/);
    }
    const duplicate = makeSnapshot();
    duplicate.skills['implementing-default'].files.push({
      ...duplicate.skills['implementing-default'].files[0],
      path: 'scripts/run.sh',
    });
    expect(() => parseRunSnapshot(JSON.stringify(duplicate))).toThrow(/duplicate file path/);

    const nested = makeSnapshot();
    nested.skills['implementing-default'].files[0].path = 'scripts/sub/run.sh';
    expect(parseRunSnapshot(JSON.stringify(nested))).toEqual(nested);
  });

  it('applies the workflow definition step rules to snapshot steps', () => {
    const duplicateId = makeSnapshot();
    duplicateId.steps[1].id = 'plan';
    expect(() => parseRunSnapshot(JSON.stringify(duplicateId))).toThrow(/duplicate step id/);

    const laterAfter = makeSnapshot();
    laterAfter.steps[0].after = ['implement'];
    expect(() => parseRunSnapshot(JSON.stringify(laterAfter))).toThrow(/written above/);

    const duplicateAfter = makeSnapshot();
    duplicateAfter.steps[1].after = ['plan', 'plan'];
    expect(() => parseRunSnapshot(JSON.stringify(duplicateAfter))).toThrow(/duplicate step "plan" in after/);

    const badOnFail = makeSnapshot();
    badOnFail.steps[1].onFail = 'review';
    expect(() => parseRunSnapshot(JSON.stringify(badOnFail))).toThrow(/not an earlier step/);

    const noConfirm = makeSnapshot();
    noConfirm.steps[0].confirm = false;
    expect(() => parseRunSnapshot(JSON.stringify(noConfirm))).toThrow(/needs a confirm = true step/);

    const maxRetriesWithoutOnFail = makeSnapshot();
    maxRetriesWithoutOnFail.steps[0].maxRetries = 2;
    expect(() => parseRunSnapshot(JSON.stringify(maxRetriesWithoutOnFail))).toThrow(/maxRetries needs onFail/);

    const multiProfileWrites = makeSnapshot();
    multiProfileWrites.steps[2].profiles = ['default', 'review'];
    multiProfileWrites.steps[2].writes = true;
    expect(() => parseRunSnapshot(JSON.stringify(multiProfileWrites))).toThrow(/two or more profiles cannot have writes/);

    const multiProfileRun = makeSnapshot();
    multiProfileRun.steps[2].profiles = ['default', 'review'];
    multiProfileRun.steps[2].conversation = 'run';
    expect(() => parseRunSnapshot(JSON.stringify(multiProfileRun))).toThrow(/two or more profiles need conversation = "new"/);

    const duplicateProfile = makeSnapshot();
    duplicateProfile.steps[0].profiles = ['default', 'default', 'other'];
    expect(() => parseRunSnapshot(JSON.stringify(duplicateProfile))).toThrow(/duplicate profile "default"/);

    const parallelWrites = makeSnapshot();
    parallelWrites.steps[2].after = ['plan'];
    parallelWrites.steps[2].writes = true;
    expect(() => parseRunSnapshot(JSON.stringify(parallelWrites))).toThrow(/parallel with "review": writes = true cannot run in parallel/);

    const parallelRead = makeSnapshot();
    parallelRead.steps[2].after = ['plan'];
    parallelRead.steps[1].writes = false;
    expect(() => parseRunSnapshot(JSON.stringify(parallelRead))).not.toThrow();

    const parallelRun = makeSnapshot();
    parallelRun.steps[2].after = ['plan'];
    parallelRun.steps[2].conversation = 'run';
    expect(() => parseRunSnapshot(JSON.stringify(parallelRun))).toThrow(/both use conversation = "run"/);
  });

  it('rejects unused profiles, skills and modules in a snapshot', () => {
    const unusedProfile = makeSnapshot();
    unusedProfile.profiles.unused = makeProfile({ id: 3 });
    expect(() => parseRunSnapshot(JSON.stringify(unusedProfile))).toThrow(/profile "unused" is not used/);

    const unusedSkill = makeSnapshot();
    unusedSkill.skills['unused-skill'] = { layer: 'builtin', body: 'Unused', files: [] };
    expect(() => parseRunSnapshot(JSON.stringify(unusedSkill))).toThrow(/skill "unused-skill" is not used/);

    const unusedModule = makeSnapshot();
    unusedModule.modules.unused = 'Unused';
    expect(() => parseRunSnapshot(JSON.stringify(unusedModule))).toThrow(/module "unused" is not used/);

    const usedModule = makeSnapshot();
    usedModule.skills['planning-default'].body = 'Use {{module.guide}}';
    usedModule.modules.guide = 'Guide';
    expect(parseRunSnapshot(JSON.stringify(usedModule))).toEqual(usedModule);
  });

  it('rejects a run conversation whose steps use different harnesses', () => {
    const mixed = makeSnapshot();
    mixed.steps[0].conversation = 'run';
    mixed.steps[1].conversation = 'run';
    mixed.profiles.other = makeProfile({ id: 4, harness: 'codex' });
    mixed.steps[1].profiles = ['other'];
    expect(() => parseRunSnapshot(JSON.stringify(mixed))).toThrow(/run conversation use different harnesses \(claude, codex\)/);
  });
});

type AnyEvaluation = { steps: Array<{ question?: string; choices?: string[]; when?: Record<string, string> }> };

describe('run snapshots with an evaluation', () => {
  const withEvaluation = (): WorkflowRunSnapshot => {
    const snapshot: WorkflowRunSnapshot = makeSnapshot();
    snapshot.steps.push(
      { id: 'size', kind: 'evaluate', label: 'size', question: '{{module.common}}?', choices: ['small', 'large'], after: ['review'], confirm: false, profiles: ['default'] },
      { id: 'extra', label: 'extra', skill: 'planning-default', after: ['size'], when: { size: 'large' }, confirm: false, writes: false, conversation: 'new', profiles: ['default'] },
    );
    snapshot.modules = { common: 'rules' };
    return snapshot;
  };

  it('is read back as written', () => {
    expect(parseRunSnapshot(JSON.stringify(withEvaluation()))).toEqual(withEvaluation());
  });

  it.each<[string, (s: AnyEvaluation) => void]>([
    ['question', (s) => { s.steps[3].question = 'other {{module.common}}'; }],
    ['choices', (s) => { s.steps[3].choices = ['small', 'large', 'huge']; }],
    ['when', (s) => { s.steps[4].when = { size: 'small' }; }],
  ])('has another fingerprint for another %s', (_name, edit) => {
    const changed = withEvaluation();
    edit(changed as unknown as AnyEvaluation);
    expect(hashRunSnapshot(changed)).not.toBe(hashRunSnapshot(withEvaluation()));
  });

  it('refuses a module of a question that is not there, and a when that names no answer', () => {
    const missing = withEvaluation();
    missing.modules = {};
    expect(() => parseRunSnapshot(JSON.stringify(missing))).toThrow('step "size" uses module "common"');
    const wrong = withEvaluation();
    wrong.steps[4].when = { size: 'huge' };
    expect(() => parseRunSnapshot(JSON.stringify(wrong))).toThrow('not one of the choices');
  });
});
