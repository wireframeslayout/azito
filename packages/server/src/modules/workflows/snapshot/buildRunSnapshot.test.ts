import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { z } from 'zod';
import { resolveRoot } from '../../../shared/releaseInfo';
import { loadPromptModules } from '../../prompt/PromptModuleLoader';
import type { ExecutionProfile } from '../../profiles/ExecutionProfile';
import { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import type { Workflow, WorkflowLayer, AgentWorkflowStep, WorkflowStep } from '../Workflow';
import { STEP_KIND_RULES, type StepKindRule, type WorkflowStepToml } from '../stepKindRules';
import { parseWorkflowToml } from '../workflowSchema';
import { WorkflowLoader, type WorkflowLookup } from '../WorkflowLoader';
import { buildRunSnapshot } from './buildRunSnapshot';
import type { RunSnapshotSources, SkillLookup } from './snapshotSourceTypes';
import { hashRunSnapshot, parseRunSnapshot } from './fingerprint';
import type { RunTarget, SnapshotSkillFile, SnapshotAgentStep, SnapshotStep } from './RunSnapshotContent';

const fsControl = vi.hoisted(() => ({
  vanishPath: null as string | null,
  beforeOpen: null as ((file: string) => void) | null,
  afterOpen: null as ((file: string) => void) | null,
}));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    openSync: ((file: Parameters<typeof actual.openSync>[0], flags: Parameters<typeof actual.openSync>[1], mode?: Parameters<typeof actual.openSync>[2]) => {
      if (typeof file === 'string') {
        if (fsControl.vanishPath !== null && file === fsControl.vanishPath) {
          const err = new Error('gone') as NodeJS.ErrnoException;
          err.code = 'ENOENT';
          throw err;
        }
        fsControl.beforeOpen?.(file);
      }
      const fd = mode === undefined ? actual.openSync(file, flags) : actual.openSync(file, flags, mode);
      if (typeof file === 'string') fsControl.afterOpen?.(file);
      return fd;
    }) as typeof actual.openSync,
  };
});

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
      tokenDigest: crypto.createHash('sha256').update('repository-token-value').digest('hex'),
    },
    secrets: { namesDigest: crypto.createHash('sha256').update('SECRET_NAME\0').digest('hex') },
  };
}

function makeProfile(name: string, overrides: Partial<ExecutionProfile> = {}): ExecutionProfile {
  return {
    id: 1,
    name,
    label: name,
    harness: 'claude',
    model: null,
    effort: null,
    permissionMode: 'bypassPermissions',
    extraArgs: [],
    sourceUnitId: null,
    rev: 1,
    createdAt: '2026-01-01T00:00:00Z',
    updatedAt: '2026-01-01T00:00:00Z',
    ...overrides,
  };
}

function makeWorkflow(steps: WorkflowStep[], name = 'wf'): Workflow {
  return {
    name,
    label: 'Workflow',
    standalone: true,
    input: { kind: 'request', label: '', required: false },
    trigger: { allow: ['now'], default: 'now', events: [] },
    target: { many: false },
    run: { each: 'subthread', whenWaiting: 'start_next', maxParallel: 3 },
    steps,
  };
}

function step(overrides: Partial<AgentWorkflowStep> & { id: string }): AgentWorkflowStep {
  return {
    kind: 'agent',
    label: overrides.id,
    skill: 'skill-a',
    after: [],
    confirm: false,
    writes: false,
    conversation: 'new',
    ...overrides,
  };
}

function foundWorkflow(workflow: Workflow, layer: WorkflowLayer = 'builtin', version = 'v1'): WorkflowLookup {
  return {
    kind: 'found',
    loaded: { workflow, layer, overrides: [], version, source: '/tmp/workflow.toml' },
    raw: '',
  };
}

function makeSources(input: {
  workflow?: WorkflowLookup;
  profiles?: Record<string, ExecutionProfile>;
  skills?: Record<string, SkillLookup>;
  modules?: Record<string, string>;
}): RunSnapshotSources {
  return {
    workflow: () => input.workflow ?? { kind: 'not_found' },
    profile: (name) => input.profiles?.[name] ?? null,
    skill: (name) => input.skills?.[name] ?? { kind: 'not_found' },
    module: (name) => input.modules?.[name] ?? null,
  };
}

let tmp: string;

beforeEach(() => {
  tmp = fs.mkdtempSync(path.join(os.tmpdir(), 'azito-run-snapshot-'));
});

afterEach(() => {
  fsControl.vanishPath = null;
  fsControl.beforeOpen = null;
  fsControl.afterOpen = null;
  fs.rmSync(tmp, { recursive: true, force: true });
  vi.restoreAllMocks();
});

function writeSkillDir(name: string, files: Record<string, string | Buffer> = {}): string {
  const dir = path.join(tmp, 'skills', name);
  fs.mkdirSync(dir, { recursive: true });
  for (const [rel, content] of Object.entries(files)) {
    const abs = path.join(dir, ...rel.split('/'));
    fs.mkdirSync(path.dirname(abs), { recursive: true });
    fs.writeFileSync(abs, content);
  }
  return dir;
}

function foundSkill(dir: string, body = 'Skill body'): SkillLookup {
  return { kind: 'found', layer: 'builtin', body, dir };
}

function loadWorkflowFromToml(name: string, toml: string): WorkflowLookup {
  const builtin = fs.mkdtempSync(path.join(tmp, 'workflow-builtin-'));
  fs.writeFileSync(path.join(builtin, `${name}.toml`), toml);
  const loader = new WorkflowLoader({ builtin, global: path.join(tmp, 'workflow-global') });
  return loader.get(name);
}

const singleStep = step({ id: 'plan', skill: 'skill-a' });

function simpleSources(overrides: Partial<Parameters<typeof makeSources>[0]> = {}): RunSnapshotSources {
  const dir = writeSkillDir('skill-a', { 'scripts/run.sh': 'echo hi\n' });
  return makeSources({
    workflow: foundWorkflow(makeWorkflow([singleStep])),
    profiles: { default: makeProfile('default') },
    skills: { 'skill-a': foundSkill(dir) },
    ...overrides,
  });
}

describe('buildRunSnapshot', () => {
  it('reads, snapshots, restores, and fingerprints a test-only kind with no profiles or skill', () => {
    const registry = STEP_KIND_RULES as unknown as Record<string, StepKindRule>;
    const pick: StepKindRule = {
      tomlFields: { prompt: z.string().min(1) },
      requiredToml: ['prompt'],
      snapshotFields: { prompt: z.string().min(1) },
      skillName: () => null,
      ownText: () => null,
      snapshotProfiles: () => [],
      normalizeToml(step: WorkflowStepToml, index: number, all: readonly WorkflowStepToml[]) {
        return {
          id: step.id,
          label: step.label ?? step.id,
          kind: 'pick',
          after: step.after ?? (index === 0 ? [] : [all[index - 1].id]),
          confirm: step.confirm,
          prompt: step.prompt,
        } as unknown as WorkflowStep;
      },
      toSnapshot(step) {
        const value = step as unknown as Record<string, unknown>;
        return {
          id: value.id as string,
          kind: 'pick',
          label: value.label as string,
          after: value.after as string[],
          confirm: value.confirm as boolean,
          prompt: value.prompt as string,
        } as unknown as SnapshotStep;
      },
      profileNames: () => [],
      conversation: () => 'new',
      ruleInput(step) {
        const value = step as unknown as Record<string, unknown>;
        return { id: value.id as string, after: value.after as string[], confirm: value.confirm as boolean };
      },
    };
    registry.pick = pick;
    try {
      const workflow = loadWorkflowFromToml('pick', 'name = "pick"\nlabel = "Pick"\n[[steps]]\nid = "ask"\nkind = "pick"\nprompt = "Pick one"');
      expect(workflow.kind).toBe('found');
      if (workflow.kind !== 'found') throw new Error('expected test workflow');
      const result = buildRunSnapshot(
        { workflowName: 'pick', projectId: null, defaultProfile: 'unused', target: makeTarget() },
        {
          workflow: () => workflow,
          profile: () => { throw new Error('choice must not resolve profiles'); },
          skill: () => { throw new Error('choice must not resolve skills'); },
          module: () => null,
        },
      );
      expect(result.ok).toBe(true);
      if (!result.ok) throw new Error('expected test snapshot');
      expect(result.snapshot.steps).toEqual([{ id: 'ask', kind: 'pick', label: 'ask', after: [], confirm: false, prompt: 'Pick one' }]);
      const restored = parseRunSnapshot(JSON.stringify(result.snapshot));
      expect(restored).toEqual(result.snapshot);
      expect(hashRunSnapshot(restored)).toBe(hashRunSnapshot(result.snapshot));
    } finally {
      delete registry.pick;
    }
  });

  it('builds a snapshot from the builtin dev-standard workflow and its builtin skills', () => {
    const workflowDir = path.join(resolveRoot(), 'harness', 'workflows');
    const sidekickDir = path.join(resolveRoot(), 'harness', 'sidekicks');
    const workflowLoader = new WorkflowLoader({ builtin: workflowDir, global: path.join(tmp, 'global') });
    const sidekickLoader = new SidekickPackageLoader(sidekickDir, path.join(tmp, 'user-sidekicks'));
    const modules = loadPromptModules();
    const sources: RunSnapshotSources = {
      workflow: (name, projectId) => workflowLoader.get(name, projectId ?? undefined),
      profile: (name) => (name === 'default' ? makeProfile('default', { id: 7, rev: 3, model: 'claude-sonnet-5-6', effort: 'medium' }) : null),
      skill: (name) => {
        const pkg = sidekickLoader.findByName(name);
        if (!pkg) return { kind: 'not_found' };
        return { kind: 'found', layer: pkg.layer, body: pkg.body, dir: pkg.dir };
      },
      module: (name) => {
        const value = (modules as unknown as Record<string, string>)[name];
        return typeof value === 'string' ? value : null;
      },
    };

    const result = buildRunSnapshot({
      workflowName: 'dev-standard',
      projectId: null,
      defaultProfile: 'default',
      target: makeTarget(),
    }, sources);

    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const snapshot = result.snapshot;
    expect(snapshot.format).toBe('steps/1');
    expect(snapshot.workflow).toMatchObject({ name: 'dev-standard', layer: 'builtin', label: '開発の標準' });
    expect(snapshot.workflow.version).toMatch(/^[0-9a-f]{64}$/);
    expect((snapshot.steps as SnapshotAgentStep[]).map((s) => [s.id, s.skill, s.after, s.conversation, s.profiles])).toEqual([
      ['plan', 'planning-default', [], 'run', ['default']],
      ['implement', 'implementing-default', ['plan'], 'run', ['default']],
      ['review', 'reviewing-default', ['implement'], 'new', ['default']],
      ['test', 'testing-default', ['review'], 'run', ['default']],
      ['push', 'pushing-default', ['test'], 'run', ['default']],
    ]);
    expect(snapshot.steps.find((s) => s.id === 'plan')).toMatchObject({ confirm: true });
    expect(snapshot.steps.find((s) => s.id === 'implement')).toMatchObject({ writes: true });
    expect(snapshot.steps.find((s) => s.id === 'review')).toMatchObject({ onFail: 'implement', maxRetries: 2 });
    expect(snapshot.steps.find((s) => s.id === 'push')).toMatchObject({ writes: true, verify: 'push' });
    expect(Object.keys(snapshot.skills).sort()).toEqual([
      'implementing-default',
      'planning-default',
      'pushing-default',
      'reviewing-default',
      'testing-default',
    ]);
    expect(Object.keys(snapshot.modules).sort()).toEqual([
      'reviewPerspectives',
      'softwareDesignPrinciples',
      'uiDesignPrinciples',
    ]);
    expect(snapshot.profiles.default).toEqual({
      harness: 'claude',
      model: 'claude-sonnet-5-6',
      effort: 'medium',
      permissionMode: 'bypassPermissions',
      extraArgs: [],
      id: 7,
      rev: 3,
    });

    const pushing = snapshot.skills['pushing-default'];
    expect(pushing.files.map((f) => f.path)).toEqual(['scripts/push.mjs', 'scripts/push.sh']);
    const pushSh = pushing.files.find((f) => f.path === 'scripts/push.sh')!;
    expect(pushSh.executable).toBe(true);
    expect(pushSh.sha256).toBe(crypto.createHash('sha256').update(pushSh.content).digest('hex'));

    const parsed = parseRunSnapshot(JSON.stringify(snapshot));
    expect(hashRunSnapshot(parsed)).toBe(hashRunSnapshot(snapshot));
  });

  it('loads omitted after through WorkflowLoader and keeps comments and the explicit form fingerprint-equal', () => {
    const baseToml = `name = "demo"
label = "Demo"

[[steps]]
id = "a"
skill = "skill-a"
conversation = "new"

[[steps]]
id = "b"
skill = "skill-a"
conversation = "new"
`;
    const omittedLookup = loadWorkflowFromToml('demo', baseToml);
    const commentedLookup = loadWorkflowFromToml('demo', `# a comment only\n${baseToml}`);
    const explicitLookup = loadWorkflowFromToml('demo', baseToml.replace('id = "b"\n', 'id = "b"\nafter = ["a"]\n'));

    const dir = writeSkillDir('skill-a', { 'scripts/run.sh': 'echo hi\n' });
    const profiles = { default: makeProfile('default') };
    const skills = { 'skill-a': foundSkill(dir) };
    const build = (workflow: WorkflowLookup) =>
      buildRunSnapshot({ workflowName: 'demo', projectId: null, defaultProfile: 'default', target: makeTarget() },
        makeSources({ workflow, profiles, skills }));

    const omitted = build(omittedLookup);
    const commented = build(commentedLookup);
    const explicit = build(explicitLookup);
    expect(omitted.ok).toBe(true);
    expect(commented.ok).toBe(true);
    expect(explicit.ok).toBe(true);
    if (!omitted.ok || !commented.ok || !explicit.ok) return;

    expect(omitted.snapshot.workflow.version).not.toBe(commented.snapshot.workflow.version);
    expect(omitted.snapshot.workflow.version).not.toBe(explicit.snapshot.workflow.version);
    for (const result of [omitted, commented, explicit]) {
      expect(result.snapshot.steps.map((step) => step.after)).toEqual([[], ['a']]);
      expect(hashRunSnapshot(result.snapshot)).toBe(hashRunSnapshot(omitted.snapshot));
    }
    const withoutVersion = (snapshot: typeof omitted.snapshot) => ({
      ...snapshot,
      workflow: { ...snapshot.workflow, version: 'ignored' },
    });
    expect(withoutVersion(commented.snapshot)).toEqual(withoutVersion(omitted.snapshot));
    expect(withoutVersion(explicit.snapshot)).toEqual(withoutVersion(omitted.snapshot));
  });

  it('returns all three problems at once and does not build a snapshot', () => {
    const workflow = makeWorkflow([
      step({ id: 'missing-profile', profiles: ['nope'] }),
      step({ id: 'missing-skill', skill: 'absent-skill' }),
      step({ id: 'missing-module', skill: 'uses-module', after: ['missing-skill'] }),
    ]);
    const dir = writeSkillDir('uses-module', { 'scripts/x.sh': 'x' });
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(workflow),
        profiles: { default: makeProfile('default') },
        skills: {
          'skill-a': foundSkill(writeSkillDir('skill-a')),
          'uses-module': foundSkill(dir, 'Use {{module.absent}} here'),
        },
        modules: {},
      }));

    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((p) => [p.stepId, p.code, p.name])).toEqual([
      ['missing-profile', 'profile_not_found', 'nope'],
      ['missing-skill', 'skill_not_found', 'absent-skill'],
      ['missing-module', 'module_not_found', 'absent'],
    ]);
    expect('snapshot' in result).toBe(false);
  });

  it('uses defaultProfile when a step omits profiles and reports a missing default per using step', () => {
    const workflow = makeWorkflow([
      step({ id: 'a' }),
      step({ id: 'b', after: ['a'] }),
      step({ id: 'c', after: ['b'], profiles: ['explicit'] }),
    ]);
    const dir = writeSkillDir('skill-a');
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'missing-default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(workflow),
        profiles: { explicit: makeProfile('explicit') },
        skills: { 'skill-a': foundSkill(dir) },
      }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((p) => [p.stepId, p.code, p.name])).toEqual([
      ['a', 'profile_not_found', 'missing-default'],
      ['b', 'profile_not_found', 'missing-default'],
    ]);

    const explicitOnly = makeWorkflow([step({ id: 'c', profiles: ['explicit'] })]);
    const okResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'missing-default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(explicitOnly),
        profiles: { explicit: makeProfile('explicit') },
        skills: { 'skill-a': foundSkill(dir) },
      }));
    expect(okResult.ok).toBe(true);
  });

  it('checks harness across every conversation = "run" step, including branched steps separated by a new conversation', () => {
    const workflow = makeWorkflow([
      step({ id: 'a', conversation: 'run', profiles: ['p-claude'] }),
      step({ id: 'b', conversation: 'new', after: ['a'], profiles: ['p-codex'] }),
      step({ id: 'c', conversation: 'run', after: ['b'], profiles: ['p-codex'] }),
      step({ id: 'd', conversation: 'run', after: ['c'], profiles: ['p-claude-2'] }),
    ]);
    const dir = writeSkillDir('skill-a');
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'p-claude', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(workflow),
        profiles: {
          'p-claude': makeProfile('p-claude', { harness: 'claude' }),
          'p-claude-2': makeProfile('p-claude-2', { harness: 'claude' }),
          'p-codex': makeProfile('p-codex', { harness: 'codex' }),
        },
        skills: { 'skill-a': foundSkill(dir) },
      }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((p) => [p.stepId, p.code, p.name])).toEqual([
      ['c', 'conversation_profiles', 'p-codex'],
    ]);
  });

  it('accepts run steps with different profiles on the same harness and rejects a run step with several profiles', () => {
    const sameHarness = makeWorkflow([
      step({ id: 'a', conversation: 'run', profiles: ['p1'] }),
      step({ id: 'b', conversation: 'run', after: ['a'], profiles: ['p2'] }),
    ]);
    const dir = writeSkillDir('skill-a');
    const profiles = {
      p1: makeProfile('p1', { harness: 'claude' }),
      p2: makeProfile('p2', { harness: 'claude' }),
    };
    const ok = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'p1', target: makeTarget() },
      makeSources({ workflow: foundWorkflow(sameHarness), profiles, skills: { 'skill-a': foundSkill(dir) } }));
    expect(ok.ok).toBe(true);

    const multi = makeWorkflow([step({ id: 'a', conversation: 'run', profiles: ['p1', 'p2'] })]);
    const bad = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'p1', target: makeTarget() },
      makeSources({ workflow: foundWorkflow(multi), profiles, skills: { 'skill-a': foundSkill(dir) } }));
    expect(bad.ok).toBe(false);
    if (bad.ok) return;
    expect(bad.problems.map((p) => [p.stepId, p.code])).toEqual([['a', 'conversation_profiles']]);
  });

  it('reports missing, broken and unreadable skills separately', () => {
    const workflow = makeWorkflow([
      step({ id: 'a', skill: 'missing' }),
      step({ id: 'b', skill: 'broken', after: ['a'] }),
      step({ id: 'c', skill: 'unreadable', after: ['b'] }),
    ]);
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(workflow),
        profiles: { default: makeProfile('default') },
        skills: {
          broken: { kind: 'broken', message: 'SKILL.md frontmatter is not terminated' },
          unreadable: { kind: 'unreadable', message: 'permission denied' },
        },
      }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.map((p) => [p.stepId, p.code])).toEqual([
      ['a', 'skill_not_found'],
      ['b', 'skill_broken'],
      ['c', 'skill_unreadable'],
    ]);
  });

  it('rejects symlinks, non-directory roots, non-UTF-8 files and files that vanish while reading', () => {
    const dir = writeSkillDir('skill-a', {
      'scripts/good.sh': 'ok',
      'scripts/bad.bin': Buffer.from([0xff, 0xfe, 0xfd]),
      'references/doc.md': 'doc',
    });
    fs.symlinkSync(path.join(dir, 'scripts', 'good.sh'), path.join(dir, 'references', 'link.md'));
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([singleStep])),
        profiles: { default: makeProfile('default') },
        skills: { 'skill-a': foundSkill(dir) },
      }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    expect(result.problems.every((p) => p.code === 'skill_unreadable')).toBe(true);
    expect(result.problems.map((p) => p.message).join('\n')).toContain('bad.bin');
    expect(result.problems.map((p) => p.message).join('\n')).toContain('link.md');

    const rootLink = writeSkillDir('root-link');
    fs.symlinkSync(path.join(tmp, 'nowhere'), path.join(rootLink, 'scripts'));
    const rootLinkResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'root-link' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'root-link': foundSkill(rootLink) },
      }));
    expect(rootLinkResult.ok).toBe(false);
    if (!rootLinkResult.ok) expect(rootLinkResult.problems[0]).toMatchObject({ code: 'skill_unreadable' });
    expect(fs.existsSync(rootLink)).toBe(true);

    const notDir = writeSkillDir('not-dir');
    fs.writeFileSync(path.join(notDir, 'scripts'), 'file');
    const notDirResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'not-dir' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'not-dir': foundSkill(notDir) },
      }));
    expect(notDirResult.ok).toBe(false);
    if (!notDirResult.ok) expect(notDirResult.problems[0]).toMatchObject({ code: 'skill_unreadable' });

    const vanishDir = writeSkillDir('vanish', { 'scripts/gone.sh': 'bye' });
    fsControl.vanishPath = path.join(vanishDir, 'scripts', 'gone.sh');
    const vanishResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'vanish' })])),
        profiles: { default: makeProfile('default') },
        skills: { vanish: foundSkill(vanishDir) },
      }));
    fsControl.vanishPath = null;
    expect(vanishResult.ok).toBe(false);
    if (!vanishResult.ok) expect(vanishResult.problems[0].message).toContain('gone.sh');
  });

  it('rejects skills over 200 files or 1 MiB, and a snapshot over 4 MiB', () => {
    const many = writeSkillDir('many');
    fs.mkdirSync(path.join(many, 'scripts'));
    for (let i = 0; i < 201; i++) fs.writeFileSync(path.join(many, 'scripts', `f${String(i).padStart(3, '0')}.txt`), 'x');
    const manyResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'many' })])),
        profiles: { default: makeProfile('default') },
        skills: { many: foundSkill(many) },
      }));
    expect(manyResult.ok).toBe(false);
    if (!manyResult.ok) expect(manyResult.problems).toContainEqual(expect.objectContaining({ code: 'too_large', name: 'many' }));

    const big = writeSkillDir('big', { 'scripts/big.txt': 'a'.repeat(1024 * 1024 + 1) });
    const bigResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'big' })])),
        profiles: { default: makeProfile('default') },
        skills: { big: foundSkill(big) },
      }));
    expect(bigResult.ok).toBe(false);
    if (!bigResult.ok) expect(bigResult.problems).toContainEqual(expect.objectContaining({ code: 'too_large', name: 'big' }));

    const small = writeSkillDir('small', { 'scripts/a.txt': 'a' });
    const hugeModule = 'm'.repeat(4 * 1024 * 1024);
    const hugeResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'small' })])),
        profiles: { default: makeProfile('default') },
        skills: { small: foundSkill(small, '{{module.huge}}') },
        modules: { huge: hugeModule },
      }));
    expect(hugeResult.ok).toBe(false);
    if (!hugeResult.ok) expect(hugeResult.problems).toContainEqual(expect.objectContaining({ code: 'too_large', stepId: null }));
  });

  it('keeps the snapshot equal to a snapshot built again from the same input after source files and objects change', () => {
    const workflow = makeWorkflow([singleStep]);
    const profile = makeProfile('default');
    const target = makeTarget();
    const dir = writeSkillDir('skill-a', { 'scripts/run.sh': 'echo original\n' });
    const buildFrom = (
      w: Workflow,
      p: ExecutionProfile,
      t: RunTarget,
      skillDir: string,
      body: string,
    ) => buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: t },
      makeSources({
        workflow: foundWorkflow(w, 'builtin', 'v1'),
        profiles: { default: p },
        skills: { 'skill-a': foundSkill(skillDir, body) },
      }),
    );

    const first = buildFrom(workflow, profile, target, dir, 'Original body');
    const rebuiltFromSameInput = buildFrom(
      makeWorkflow([singleStep]),
      makeProfile('default'),
      makeTarget(),
      dir,
      'Original body',
    );
    expect(first.ok).toBe(true);
    expect(rebuiltFromSameInput.ok).toBe(true);
    if (!first.ok || !rebuiltFromSameInput.ok) return;

    const referenceJson = JSON.stringify(rebuiltFromSameInput.snapshot);
    const referenceHash = hashRunSnapshot(rebuiltFromSameInput.snapshot);
    expect(JSON.stringify(first.snapshot)).toBe(referenceJson);
    expect(hashRunSnapshot(first.snapshot)).toBe(referenceHash);

    workflow.label = 'Changed';
    workflow.steps[0].label = 'Changed step';
    profile.model = 'changed-model';
    profile.extraArgs.push('--changed');
    target.task.title = 'Changed title';
    fs.writeFileSync(path.join(dir, 'scripts', 'run.sh'), 'echo changed\n');
    fs.rmSync(dir, { recursive: true, force: true });

    expect(JSON.stringify(first.snapshot)).toBe(referenceJson);
    expect(hashRunSnapshot(first.snapshot)).toBe(referenceHash);
    const parsed = parseRunSnapshot(referenceJson);
    expect(hashRunSnapshot(parsed)).toBe(referenceHash);
    expect(JSON.stringify(parsed)).toBe(referenceJson);
  });

  it('sanitizes repository URL credentials from the snapshot and never echoes the credentials', () => {
    const urlSecret = 'ghp_SENTINEL_URL_SECRET';
    const querySecret = 'url-query-SENTINEL-TOKEN';
    const target = makeTarget();
    target.repository!.url = `https://${urlSecret}@github.com/owner/repo.git?token=${querySecret}`;
    const dir = writeSkillDir('skill-a', { 'scripts/run.sh': 'echo hi\n' });
    const result = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([singleStep])),
        profiles: { default: makeProfile('default') },
        skills: { 'skill-a': foundSkill(dir) },
      }),
    );
    expect(result.ok).toBe(true);
    if (!result.ok) return;

    const snapshot = result.snapshot;
    expect(snapshot.target.repository?.url).toBe('https://github.com/owner/repo.git');
    const targetJson = JSON.stringify(snapshot.target);
    expect(targetJson).not.toContain(urlSecret);
    expect(targetJson).not.toContain(querySecret);
    expect(snapshot.target.repository?.tokenDigest).not.toBe('repository-token-value');
    expect(snapshot.target.secrets.namesDigest).not.toBe('SECRET_NAME');
    expect(parseRunSnapshot(JSON.stringify(snapshot))).toEqual(snapshot);

    const credentialed = structuredClone(snapshot);
    credentialed.target.repository!.url = `https://${urlSecret}@github.com/owner/repo.git`;
    let credentialMessage = '';
    try {
      parseRunSnapshot(JSON.stringify(credentialed));
    } catch (err) {
      credentialMessage = (err as Error).message;
    }
    expect(credentialMessage).toMatch(/repository URL/);
    expect(credentialMessage).not.toContain(urlSecret);

    const queryCredentialed = structuredClone(snapshot);
    queryCredentialed.target.repository!.url = `https://github.com/owner/repo.git?token=${querySecret}`;
    let queryMessage = '';
    try {
      parseRunSnapshot(JSON.stringify(queryCredentialed));
    } catch (err) {
      queryMessage = (err as Error).message;
    }
    expect(queryMessage).toMatch(/repository URL/);
    expect(queryMessage).not.toContain(querySecret);

    const malformedTarget = makeTarget();
    malformedTarget.repository!.url = `https://[bad?token=${urlSecret}`;
    const invalid = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: malformedTarget },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([singleStep])),
        profiles: { default: makeProfile('default') },
        skills: { 'skill-a': foundSkill(dir) },
      }),
    );
    expect(invalid.ok).toBe(false);
    if (invalid.ok) return;
    expect(invalid.problems).toContainEqual(expect.objectContaining({ code: 'target_invalid', stepId: null }));
    expect(JSON.stringify(invalid.problems)).not.toContain(urlSecret);
    expect('snapshot' in invalid).toBe(false);
  });

  it('copies extraArgs into the snapshot for launch while never echoing their values in problems or parse errors', () => {
    const secretArg = '--api-key=sk-SENTINEL-ARGUMENT-VALUE';
    const otherArg = '--other=SENTINEL-OTHER-ARG';
    const workflow = makeWorkflow([
      step({ id: 'a', conversation: 'run', profiles: ['claude-profile'] }),
      step({ id: 'b', conversation: 'run', after: ['a'], profiles: ['codex-profile'] }),
    ]);
    const dir = writeSkillDir('skill-a');
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'claude-profile', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(workflow),
        profiles: {
          'claude-profile': makeProfile('claude-profile', { harness: 'claude', extraArgs: [secretArg] }),
          'codex-profile': makeProfile('codex-profile', { harness: 'codex', extraArgs: [otherArg] }),
        },
        skills: { 'skill-a': foundSkill(dir) },
      }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const serializedProblems = JSON.stringify(result.problems);
    expect(serializedProblems).not.toContain(secretArg);
    expect(serializedProblems).not.toContain(otherArg);

    const missingModule = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'claude-profile', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'a', skill: 'skill-a', conversation: 'run', profiles: ['claude-profile'] })])),
        profiles: { 'claude-profile': makeProfile('claude-profile', { extraArgs: [secretArg] }) },
        skills: { 'skill-a': foundSkill(dir, '{{module.missing}}') },
      }));
    expect(missingModule.ok).toBe(false);
    if (!missingModule.ok) expect(JSON.stringify(missingModule.problems)).not.toContain(secretArg);

    const parsed = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'claude-profile', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'a', skill: 'skill-a', conversation: 'run', profiles: ['claude-profile'] })])),
        profiles: { 'claude-profile': makeProfile('claude-profile', { extraArgs: [secretArg] }) },
        skills: { 'skill-a': foundSkill(dir) },
      }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    expect(parsed.snapshot.profiles['claude-profile'].extraArgs).toEqual([secretArg]);
    expect(JSON.stringify(parsed.snapshot.profiles)).toContain(secretArg);

    const badArgs = structuredClone(parsed.snapshot);
    badArgs.profiles['claude-profile'].extraArgs = [{ '--api-key': secretArg } as never];
    let badArgsMessage = '';
    try {
      parseRunSnapshot(JSON.stringify(badArgs));
    } catch (err) {
      badArgsMessage = (err as Error).message;
    }
    expect(badArgsMessage).toMatch(/extraArgs\.0/);
    expect(badArgsMessage).not.toContain(secretArg);

    const badHarness = structuredClone(parsed.snapshot);
    badHarness.profiles['claude-profile'].harness = 'generic' as never;
    let badHarnessMessage = '';
    try {
      parseRunSnapshot(JSON.stringify(badHarness));
    } catch (err) {
      badHarnessMessage = (err as Error).message;
    }
    expect(badHarnessMessage).toMatch(/harness/);
    expect(badHarnessMessage).not.toContain(secretArg);
    expect(() => parseRunSnapshot('{"bad":')).toThrow(/not valid JSON/);
  });

  it('rejects a missing, linked or non-directory skill folder as unreadable', () => {
    const missingDir = path.join(tmp, 'skills', 'missing-folder');
    const missing = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'missing-folder' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'missing-folder': foundSkill(missingDir) },
      }),
    );
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.problems).toContainEqual(expect.objectContaining({ code: 'skill_unreadable', name: 'missing-folder' }));
      expect(missing.problems[0].message).toMatch(/skill folder/);
    }

    const realSkillDir = writeSkillDir('real-folder');
    const linkedDir = path.join(tmp, 'skills', 'linked-folder');
    fs.symlinkSync(realSkillDir, linkedDir);
    const linked = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'linked-folder' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'linked-folder': foundSkill(linkedDir) },
      }),
    );
    expect(linked.ok).toBe(false);
    if (!linked.ok) {
      expect(linked.problems).toContainEqual(expect.objectContaining({ code: 'skill_unreadable', name: 'linked-folder' }));
      expect(linked.problems[0].message).toMatch(/symbolic link/);
    }

    const filePath = path.join(tmp, 'skills', 'folder-file');
    fs.writeFileSync(filePath, 'not a directory');
    const notDirectory = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'folder-file' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'folder-file': foundSkill(filePath) },
      }),
    );
    expect(notDirectory.ok).toBe(false);
    if (!notDirectory.ok) {
      expect(notDirectory.problems).toContainEqual(expect.objectContaining({ code: 'skill_unreadable', name: 'folder-file' }));
      expect(notDirectory.problems[0].message).toMatch(/not a directory/);
    }
  });

  it('continues checking modules and later files after a skill file fails or passes a size limit', () => {
    const missingBody = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'bad-skill' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'bad-skill': foundSkill(path.join(tmp, 'skills', 'missing-skill'), 'Use {{module.absent}}') },
        modules: {},
      }),
    );
    expect(missingBody.ok).toBe(false);
    if (!missingBody.ok) {
      expect(missingBody.problems.map((p) => p.code)).toEqual(['skill_unreadable', 'module_not_found']);
    }

    const many = writeSkillDir('many-problems');
    fs.mkdirSync(path.join(many, 'scripts'));
    for (let i = 0; i < 200; i++) {
      fs.writeFileSync(path.join(many, 'scripts', `f${String(i).padStart(3, '0')}.txt`), 'x');
    }
    fs.writeFileSync(path.join(many, 'scripts', 'z-bad.bin'), Buffer.from([0xff, 0xfe, 0xfd]));
    const manyResult = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'many-problems' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'many-problems': foundSkill(many, 'Use {{module.absent}}') },
        modules: {},
      }),
    );
    expect(manyResult.ok).toBe(false);
    if (!manyResult.ok) {
      const codes = manyResult.problems.map((p) => p.code);
      expect(codes).toContain('too_large');
      expect(codes).toContain('skill_unreadable');
      expect(codes).toContain('module_not_found');
      expect(manyResult.problems.some((p) => p.message.includes('z-bad.bin'))).toBe(true);
    }

    const overBytes = writeSkillDir('over-bytes', {
      'scripts/a-big.bin': Buffer.alloc(1024 * 1024 + 1, 0x61),
      'scripts/b-bad.bin': Buffer.from([0xff, 0xfe, 0xfd]),
      'scripts/c-ok.txt': 'ok',
    });
    const overBytesResult = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'over-bytes' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'over-bytes': foundSkill(overBytes) },
      }),
    );
    expect(overBytesResult.ok).toBe(false);
    if (!overBytesResult.ok) {
      expect(overBytesResult.problems.map((p) => p.code)).toEqual(['too_large', 'skill_unreadable']);
      expect(overBytesResult.problems.some((p) => p.message.includes('b-bad.bin'))).toBe(true);
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a skill folder swapped to a symlink while files are read', () => {
    const dir = writeSkillDir('race-folder', { 'scripts/x.txt': 'inside' });
    const outside = path.join(tmp, 'outside-folder');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'x.txt'), 'outside secret');
    const scripts = path.join(dir, 'scripts');
    const targetPath = path.join(scripts, 'x.txt');
    fsControl.beforeOpen = (file) => {
      if (file !== targetPath) return;
      fsControl.beforeOpen = null;
      fs.rmSync(scripts, { recursive: true, force: true });
      fs.symlinkSync(outside, scripts);
    };
    const result = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'race-folder' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'race-folder': foundSkill(dir) },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toContainEqual(expect.objectContaining({ code: 'skill_unreadable', name: 'race-folder' }));
      expect(result.problems[0].message).toMatch(/does not match its path/);
      expect(JSON.stringify(result.problems)).not.toContain('outside secret');
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a file whose path no longer has the opened dev/ino after reading', () => {
    const dir = writeSkillDir('race-inode', { 'scripts/x.txt': 'inside' });
    const outside = path.join(tmp, 'outside-inode');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'x.txt'), 'outside secret');
    const scripts = path.join(dir, 'scripts');
    const saved = path.join(dir, 'scripts-saved');
    const targetPath = path.join(scripts, 'x.txt');
    fsControl.beforeOpen = (file) => {
      if (file !== targetPath) return;
      fs.renameSync(scripts, saved);
      fs.symlinkSync(outside, scripts);
    };
    fsControl.afterOpen = (file) => {
      if (file !== targetPath) return;
      fsControl.beforeOpen = null;
      fsControl.afterOpen = null;
      fs.unlinkSync(scripts);
      fs.renameSync(saved, scripts);
    };
    const result = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'race-inode' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'race-inode': foundSkill(dir) },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toContainEqual(expect.objectContaining({ code: 'skill_unreadable', name: 'race-inode' }));
      expect(result.problems[0].message).toMatch(/does not match its path/);
      expect(JSON.stringify(result.problems)).not.toContain('outside secret');
    }
  });

  it.skipIf(process.platform === 'win32')('rejects a file swapped to a symlink between listing and open', () => {
    const dir = writeSkillDir('race-file', { 'scripts/x.txt': 'inside' });
    const outside = path.join(tmp, 'outside-file');
    fs.mkdirSync(outside);
    fs.writeFileSync(path.join(outside, 'x.txt'), 'outside secret');
    const scripts = path.join(dir, 'scripts');
    const targetPath = path.join(scripts, 'x.txt');
    fsControl.beforeOpen = (file) => {
      if (file !== targetPath) return;
      fsControl.beforeOpen = null;
      fs.unlinkSync(targetPath);
      fs.symlinkSync(path.join(outside, 'x.txt'), targetPath);
    };
    const result = buildRunSnapshot(
      { workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'race-file' })])),
        profiles: { default: makeProfile('default') },
        skills: { 'race-file': foundSkill(dir) },
      }),
    );
    expect(result.ok).toBe(false);
    if (!result.ok) {
      expect(result.problems).toContainEqual(expect.objectContaining({ code: 'skill_unreadable', name: 'race-file' }));
      expect(result.problems[0].message).toMatch(/x\.txt/);
      expect(JSON.stringify(result.problems)).not.toContain('outside secret');
    }
  });

  it('reports missing or broken workflow lookups', () => {
    const missing = buildRunSnapshot({ workflowName: 'nope', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({}));
    expect(missing).toEqual({
      ok: false,
      problems: [expect.objectContaining({ stepId: null, code: 'workflow_not_found', name: 'nope' })],
    });
    const broken = buildRunSnapshot({ workflowName: 'bad', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({ workflow: { kind: 'broken', problem: { name: 'bad', layer: 'global', reason: 'invalid TOML' } } }));
    expect(broken).toEqual({
      ok: false,
      problems: [expect.objectContaining({ stepId: null, code: 'workflow_broken', name: 'bad', message: expect.stringContaining('invalid TOML') })],
    });
  });

  it('reads scripts and references below nested folders with deterministic executable flags and sorted paths', () => {
    const dir = writeSkillDir('nested', {
      'scripts/z.sh': '#!/bin/sh\necho z\n',
      'scripts/sub/a.sh': 'echo a\n',
      'references/guide.md': '# guide\n',
    });
    // Mode bits differ from the snapshot's executable rule (and are absent on Windows).
    fs.chmodSync(path.join(dir, 'scripts', 'sub', 'a.sh'), 0o644);
    fs.chmodSync(path.join(dir, 'references', 'guide.md'), 0o755);
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'nested' })])),
        profiles: { default: makeProfile('default') },
        skills: { nested: foundSkill(dir) },
      }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const files: SnapshotSkillFile[] = result.snapshot.skills.nested.files;
    expect(files.map((f) => [f.path, f.executable])).toEqual([
      ['references/guide.md', false],
      ['scripts/sub/a.sh', true],
      ['scripts/z.sh', true],
    ]);
    expect(files.every((f) => f.sha256 === crypto.createHash('sha256').update(f.content).digest('hex'))).toBe(true);
  });

  it('builds the same snapshot from a parsed workflow as from a hand-built one and does not mutate the target', () => {
    const parsed = parseWorkflowToml(`name = "demo"\nlabel = "Demo"\n\n[[steps]]\nid = "only"\nskill = "skill-a"\nconversation = "new"\nprofiles = ["default"]\n`);
    const dir = writeSkillDir('skill-a');
    const target = makeTarget();
    const result = buildRunSnapshot({ workflowName: 'demo', projectId: null, defaultProfile: 'default', target },
      makeSources({
        workflow: foundWorkflow(parsed),
        profiles: { default: makeProfile('default') },
        skills: { 'skill-a': foundSkill(dir) },
      }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.format).toBe('steps/1');
    expect(result.snapshot.workflow).toMatchObject({ name: 'demo', label: 'Demo' });
    expect(result.snapshot.steps).toEqual([
      expect.objectContaining({ id: 'only', after: [], profiles: ['default'] }),
    ]);
    target.task.title = 'mutated after';
    expect(result.snapshot.target.task.title).toBe('Title');
  });

  it('keeps the fingerprint of dev-standard, which writes no count', () => {
    const toml = fs.readFileSync(path.join(resolveRoot(), 'harness', 'workflows', 'dev-standard.toml'), 'utf8');
    const dir = writeSkillDir('stub');
    const result = buildRunSnapshot({ workflowName: 'dev-standard', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: loadWorkflowFromToml('dev-standard', toml),
        profiles: { default: makeProfile('default') },
        skills: Object.fromEntries(['planning', 'implementing', 'reviewing', 'testing', 'pushing']
          .map((phase) => [`${phase}-default`, foundSkill(dir)])),
      }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(hashRunSnapshot(result.snapshot)).toBe('82330d8aca2caccb2672feee2d33dc7322c0b9b774a81ba51e4729a6466b8497');
    const explicitToml = toml.replaceAll('skill = ', 'kind = "agent"\nskill = ');
    const explicit = buildRunSnapshot({ workflowName: 'dev-standard', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: loadWorkflowFromToml('dev-standard', explicitToml),
        profiles: { default: makeProfile('default') },
        skills: Object.fromEntries(['planning', 'implementing', 'reviewing', 'testing', 'pushing']
          .map((phase) => [`${phase}-default`, foundSkill(dir)])),
      }));
    expect(explicit.ok).toBe(true);
    if (explicit.ok) expect(hashRunSnapshot(explicit.snapshot)).toBe('82330d8aca2caccb2672feee2d33dc7322c0b9b774a81ba51e4729a6466b8497');
  });

  it('writes a count as that many times the one profile, the run\'s default without one', () => {
    const toml = `name = "demo"\nlabel = "Demo"\n\n[[steps]]\nid = "a"\nskill = "skill-a"\nconversation = "new"\ncount = 2\n\n`
      + `[[steps]]\nid = "b"\nskill = "skill-a"\nconversation = "new"\ncount = 3\nprofiles = ["p"]\n`;
    const result = buildRunSnapshot({ workflowName: 'demo', projectId: null, defaultProfile: 'default', target: makeTarget() },
      simpleSources({ workflow: foundWorkflow(parseWorkflowToml(toml)), profiles: { default: makeProfile('default'), p: makeProfile('p') } }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    expect(result.snapshot.steps.map((s) => s.profiles)).toEqual([['default', 'default'], ['p', 'p', 'p']]);
    expect(result.snapshot.steps.some((s) => 'count' in s)).toBe(false);
    expect(parseRunSnapshot(JSON.stringify(result.snapshot))).toEqual(result.snapshot);
    const mixed = structuredClone(result.snapshot);
    mixed.steps[1].profiles = ['p', 'p', 'default'];
    expect(() => parseRunSnapshot(JSON.stringify(mixed))).toThrow(/duplicate profile "p"/);
  });
});

describe('buildRunSnapshot: evaluate', () => {
  it('fills the default profile, reads the modules of the question and needs no skill', () => {
    const workflow = loadWorkflowFromToml('routes', 'name = "routes"\nlabel = "Routes"\n'
      + '[[steps]]\nid = "size"\nkind = "evaluate"\nquestion = "{{module.common}}"\nchoices = ["small", "large"]\n'
      + '[[steps]]\nid = "more"\nskill = "skill-a"\nconversation = "new"\nwhen = { size = "large" }\n');
    const dir = writeSkillDir('skill-a');
    const result = buildRunSnapshot(
      { workflowName: 'routes', projectId: null, defaultProfile: 'default', target: makeTarget() },
      simpleSources({ workflow, skills: { 'skill-a': foundSkill(dir) }, modules: { common: 'rules' } }),
    );
    if (!result.ok) throw new Error(JSON.stringify(result.problems));
    expect(result.snapshot.steps[0]).toEqual({
      id: 'size', kind: 'evaluate', label: 'size', question: '{{module.common}}', choices: ['small', 'large'], after: [],
      confirm: false, profiles: ['default'],
    });
    expect(result.snapshot.steps[1].when).toEqual({ size: 'large' });
    expect(result.snapshot.modules).toEqual({ common: 'rules' });
    expect(Object.keys(result.snapshot.skills)).toEqual(['skill-a']);
  });
});
