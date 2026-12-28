import * as crypto from 'crypto';
import * as fs from 'fs';
import * as os from 'os';
import * as path from 'path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { resolveRoot } from '../../../shared/releaseInfo';
import { loadPromptModules } from '../../prompt/PromptModuleLoader';
import type { ExecutionProfile } from '../../profiles/ExecutionProfile';
import { SidekickPackageLoader } from '../../sidekicks/SidekickPackageLoader';
import type { Workflow, WorkflowLayer, WorkflowStep } from '../Workflow';
import { parseWorkflowToml } from '../workflowSchema';
import { WorkflowLoader, type WorkflowLookup } from '../WorkflowLoader';
import {
  buildRunSnapshot,
  type RunSnapshotSources,
  type SkillLookup,
} from './buildRunSnapshot';
import { hashRunSnapshot, parseRunSnapshot } from './fingerprint';
import type { RunTarget, SnapshotSkillFile } from './RunSnapshotContent';

const fsControl = vi.hoisted(() => ({ vanishPath: null as string | null }));

vi.mock('fs', async (importOriginal) => {
  const actual = await importOriginal<typeof import('fs')>();
  return {
    ...actual,
    readFileSync: ((file: Parameters<typeof actual.readFileSync>[0], ...args: unknown[]) => {
      if (typeof file === 'string' && fsControl.vanishPath !== null && file === fsControl.vanishPath) {
        const err = new Error('gone') as NodeJS.ErrnoException;
        err.code = 'ENOENT';
        throw err;
      }
      return (actual.readFileSync as (...a: unknown[]) => unknown)(file, ...args);
    }) as typeof actual.readFileSync,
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
    input: { kind: 'request', label: '', required: false },
    trigger: { allow: ['now'], default: 'now', events: [] },
    target: { many: false },
    run: { each: 'subthread', whenWaiting: 'start_next', maxParallel: 3 },
    steps,
  };
}

function step(overrides: Partial<WorkflowStep> & { id: string }): WorkflowStep {
  return {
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

function foundSkill(name: string, dir: string, body = 'Skill body'): SkillLookup {
  return { kind: 'found', name, layer: 'builtin', body, dir };
}

const singleStep = step({ id: 'plan', skill: 'skill-a' });

function simpleSources(overrides: Partial<Parameters<typeof makeSources>[0]> = {}): RunSnapshotSources {
  const dir = writeSkillDir('skill-a', { 'scripts/run.sh': 'echo hi\n' });
  return makeSources({
    workflow: foundWorkflow(makeWorkflow([singleStep])),
    profiles: { default: makeProfile('default') },
    skills: { 'skill-a': foundSkill('skill-a', dir) },
    ...overrides,
  });
}

describe('buildRunSnapshot', () => {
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
        return { kind: 'found', name: pkg.name, layer: pkg.layer, body: pkg.body, dir: pkg.dir };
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
    expect(snapshot.steps.map((s) => [s.id, s.skill, s.after, s.conversation, s.profiles])).toEqual([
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
    // Windows has no POSIX execute bits; stat reports none there.
    if (process.platform !== 'win32') expect(pushSh.executable).toBe(true);
    expect(pushSh.sha256).toBe(crypto.createHash('sha256').update(pushSh.content).digest('hex'));

    const parsed = parseRunSnapshot(JSON.stringify(snapshot));
    expect(hashRunSnapshot(parsed)).toBe(hashRunSnapshot(snapshot));
  });

  it('fills omitted after with the previous step and yields the same fingerprint as the explicit form', () => {
    const rawSteps: Array<Omit<WorkflowStep, 'after'> & { after?: string[] }> = [
      { id: 'a', label: 'A', skill: 'skill-a', confirm: false, writes: false, conversation: 'new' },
      { id: 'b', label: 'B', skill: 'skill-a', confirm: false, writes: false, conversation: 'new' },
    ];
    const omitted = makeWorkflow(rawSteps as WorkflowStep[]);
    const explicit = makeWorkflow([
      step({ id: 'a', label: 'A', after: [], skill: 'skill-a', conversation: 'new' }),
      step({ id: 'b', label: 'B', after: ['a'], skill: 'skill-a', conversation: 'new' }),
    ]);
    const dir = writeSkillDir('skill-a', { 'scripts/run.sh': 'echo hi\n' });
    const profiles = { default: makeProfile('default') };
    const skills = { 'skill-a': foundSkill('skill-a', dir) };

    const a = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({ workflow: foundWorkflow(omitted), profiles, skills }));
    const b = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({ workflow: foundWorkflow(explicit), profiles, skills }));

    expect(a.ok).toBe(true);
    expect(b.ok).toBe(true);
    if (!a.ok || !b.ok) return;
    expect(a.snapshot.steps.map((s) => s.after)).toEqual([[], ['a']]);
    expect(b.snapshot.steps.map((s) => s.after)).toEqual([[], ['a']]);
    expect(hashRunSnapshot(a.snapshot)).toBe(hashRunSnapshot(b.snapshot));
    expect(JSON.stringify(a.snapshot)).toBe(JSON.stringify(b.snapshot));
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
          'skill-a': foundSkill('skill-a', writeSkillDir('skill-a')),
          'uses-module': foundSkill('uses-module', dir, 'Use {{module.absent}} here'),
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
        skills: { 'skill-a': foundSkill('skill-a', dir) },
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
        skills: { 'skill-a': foundSkill('skill-a', dir) },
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
        skills: { 'skill-a': foundSkill('skill-a', dir) },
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
      makeSources({ workflow: foundWorkflow(sameHarness), profiles, skills: { 'skill-a': foundSkill('skill-a', dir) } }));
    expect(ok.ok).toBe(true);

    const multi = makeWorkflow([step({ id: 'a', conversation: 'run', profiles: ['p1', 'p2'] })]);
    const bad = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'p1', target: makeTarget() },
      makeSources({ workflow: foundWorkflow(multi), profiles, skills: { 'skill-a': foundSkill('skill-a', dir) } }));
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
        skills: { 'skill-a': foundSkill('skill-a', dir) },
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
        skills: { 'root-link': foundSkill('root-link', rootLink) },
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
        skills: { 'not-dir': foundSkill('not-dir', notDir) },
      }));
    expect(notDirResult.ok).toBe(false);
    if (!notDirResult.ok) expect(notDirResult.problems[0]).toMatchObject({ code: 'skill_unreadable' });

    const vanishDir = writeSkillDir('vanish', { 'scripts/gone.sh': 'bye' });
    fsControl.vanishPath = path.join(vanishDir, 'scripts', 'gone.sh');
    const vanishResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'vanish' })])),
        profiles: { default: makeProfile('default') },
        skills: { vanish: foundSkill('vanish', vanishDir) },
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
        skills: { many: foundSkill('many', many) },
      }));
    expect(manyResult.ok).toBe(false);
    if (!manyResult.ok) expect(manyResult.problems).toContainEqual(expect.objectContaining({ code: 'too_large', name: 'many' }));

    const big = writeSkillDir('big', { 'scripts/big.txt': 'a'.repeat(1024 * 1024 + 1) });
    const bigResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'big' })])),
        profiles: { default: makeProfile('default') },
        skills: { big: foundSkill('big', big) },
      }));
    expect(bigResult.ok).toBe(false);
    if (!bigResult.ok) expect(bigResult.problems).toContainEqual(expect.objectContaining({ code: 'too_large', name: 'big' }));

    const small = writeSkillDir('small', { 'scripts/a.txt': 'a' });
    const hugeModule = 'm'.repeat(4 * 1024 * 1024);
    const hugeResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'small' })])),
        profiles: { default: makeProfile('default') },
        skills: { small: foundSkill('small', small, '{{module.huge}}') },
        modules: { huge: hugeModule },
      }));
    expect(hugeResult.ok).toBe(false);
    if (!hugeResult.ok) expect(hugeResult.problems).toContainEqual(expect.objectContaining({ code: 'too_large', stepId: null }));
  });

  it('keeps the snapshot and its fingerprint unchanged after source files and profiles change or are deleted', () => {
    const dir = writeSkillDir('skill-a', { 'scripts/run.sh': 'echo original\n' });
    const sources = makeSources({
      workflow: foundWorkflow(makeWorkflow([singleStep]), 'builtin', 'v1'),
      profiles: { default: makeProfile('default') },
      skills: { 'skill-a': foundSkill('skill-a', dir, 'Original body') },
    });
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() }, sources);
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const beforeJson = JSON.stringify(result.snapshot);
    const beforeHash = hashRunSnapshot(result.snapshot);

    fs.writeFileSync(path.join(dir, 'scripts', 'run.sh'), 'echo changed\n');
    fs.rmSync(dir, { recursive: true, force: true });
    const changedSources: RunSnapshotSources = {
      workflow: () => ({ kind: 'not_found' }),
      profile: () => makeProfile('default', { model: 'changed-model' }),
      skill: () => ({ kind: 'not_found' }),
      module: () => null,
    };
    expect(JSON.stringify(result.snapshot)).toBe(beforeJson);
    expect(hashRunSnapshot(result.snapshot)).toBe(beforeHash);
    expect(changedSources.profile('default')?.model).toBe('changed-model');

    const parsed = parseRunSnapshot(beforeJson);
    expect(hashRunSnapshot(parsed)).toBe(beforeHash);
    expect(JSON.stringify(parsed)).toBe(beforeJson);
  });

  it('never puts extra argument values into problem messages or thrown errors', () => {
    const secretArg = '--api-key=sk-SENTINEL-ARGUMENT-VALUE';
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
          'codex-profile': makeProfile('codex-profile', { harness: 'codex', extraArgs: ['--other=SENTINEL-OTHER-ARG'] }),
        },
        skills: { 'skill-a': foundSkill('skill-a', dir) },
      }));
    expect(result.ok).toBe(false);
    if (result.ok) return;
    const serializedProblems = JSON.stringify(result.problems);
    expect(serializedProblems).not.toContain('sk-SENTINEL-ARGUMENT-VALUE');
    expect(serializedProblems).not.toContain('SENTINEL-OTHER-ARG');

    const okResult = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'claude-profile', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'a', skill: 'skill-a', conversation: 'run', profiles: ['claude-profile'] })])),
        profiles: { 'claude-profile': makeProfile('claude-profile', { extraArgs: [secretArg] }) },
        skills: { 'skill-a': foundSkill('skill-a', dir, '{{module.missing}}') },
      }));
    expect(okResult.ok).toBe(false);
    if (!okResult.ok) expect(JSON.stringify(okResult.problems)).not.toContain('sk-SENTINEL-ARGUMENT-VALUE');

    const parsed = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'claude-profile', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'a', skill: 'skill-a', conversation: 'run', profiles: ['claude-profile'] })])),
        profiles: { 'claude-profile': makeProfile('claude-profile', { extraArgs: [secretArg] }) },
        skills: { 'skill-a': foundSkill('skill-a', dir) },
      }));
    expect(parsed.ok).toBe(true);
    if (!parsed.ok) return;
    const content = JSON.stringify(parsed.snapshot);
    expect(content).not.toContain('repository-token-value');
    expect(content).not.toContain('SECRET_VALUE_PLAINTEXT');
    expect(parsed.snapshot.target.repository?.tokenDigest).not.toBe('repository-token-value');
    expect(parsed.snapshot.target.secrets.namesDigest).not.toBe('SECRET_NAME');
    expect(() => parseRunSnapshot('{"bad":')).toThrow(/not valid JSON/);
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

  it('reads scripts and references below nested folders with executable flags and sorted paths', () => {
    const dir = writeSkillDir('nested', {
      'scripts/z.sh': '#!/bin/sh\necho z\n',
      'scripts/sub/a.sh': 'echo a\n',
      'references/guide.md': '# guide\n',
    });
    fs.chmodSync(path.join(dir, 'scripts', 'z.sh'), 0o755);
    fs.chmodSync(path.join(dir, 'references', 'guide.md'), 0o644);
    const result = buildRunSnapshot({ workflowName: 'wf', projectId: null, defaultProfile: 'default', target: makeTarget() },
      makeSources({
        workflow: foundWorkflow(makeWorkflow([step({ id: 'plan', skill: 'nested' })])),
        profiles: { default: makeProfile('default') },
        skills: { nested: foundSkill('nested', dir) },
      }));
    expect(result.ok).toBe(true);
    if (!result.ok) return;
    const files: SnapshotSkillFile[] = result.snapshot.skills.nested.files;
    // Windows has no POSIX execute bits; stat reports none there.
    expect(files.map((f) => [f.path, f.executable])).toEqual([
      ['references/guide.md', false],
      ['scripts/sub/a.sh', false],
      ['scripts/z.sh', process.platform !== 'win32'],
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
        skills: { 'skill-a': foundSkill('skill-a', dir) },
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
});
