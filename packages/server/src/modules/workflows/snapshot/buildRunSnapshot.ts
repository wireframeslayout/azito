import type { ExecutionProfile } from '../../profiles/ExecutionProfile';
import type { WorkflowLookup } from '../WorkflowLoader';
import type { WorkflowStep } from '../Workflow';
import { readSkillFiles } from './readSkillFiles';
import {
  MAX_RUN_SNAPSHOT_BYTES,
  MAX_SKILL_SNAPSHOT_BYTES,
  MAX_SKILL_SNAPSHOT_FILES,
  RUN_SNAPSHOT_FORMAT,
  type RunTarget,
  type SnapshotProfile,
  type SnapshotSkill,
  type SnapshotStep,
  type WorkflowRunSnapshot,
} from './RunSnapshotContent';

export type SkillLookup =
  | { kind: 'found'; name: string; layer: string; body: string; dir: string }
  | { kind: 'not_found' }
  | { kind: 'broken'; message: string }
  | { kind: 'unreadable'; message: string };

export interface RunSnapshotSources {
  workflow(name: string, projectId: number | null): WorkflowLookup;
  profile(name: string): ExecutionProfile | null;
  skill(name: string): SkillLookup;
  module(name: string): string | null;
}

export interface RunSnapshotInput {
  workflowName: string;
  projectId: number | null;
  defaultProfile: string;
  target: RunTarget;
}

export type RunSnapshotProblemCode =
  | 'workflow_not_found'
  | 'workflow_broken'
  | 'profile_not_found'
  | 'skill_not_found'
  | 'skill_broken'
  | 'skill_unreadable'
  | 'module_not_found'
  | 'too_large'
  | 'conversation_profiles';

export interface RunSnapshotProblem {
  stepId: string | null;
  code: RunSnapshotProblemCode;
  name: string;
  message: string;
}

export type RunSnapshotResult = { ok: true; snapshot: WorkflowRunSnapshot } | { ok: false; problems: RunSnapshotProblem[] };

type StepSkillOutcome =
  | { ok: true; skill: SnapshotSkill }
  | { ok: false; problems: Array<{ code: RunSnapshotProblemCode; name: string; message: string }> };

const MODULE_REFERENCE = /\{\{module\.(\w+)\}\}/g;

function extractModuleNames(body: string): string[] {
  const names = new Set<string>();
  for (const match of body.matchAll(MODULE_REFERENCE)) names.add(match[1]);
  return [...names];
}

function addProblem(problems: RunSnapshotProblem[], seen: Set<string>, problem: RunSnapshotProblem): void {
  const key = `${problem.stepId ?? ''}\0${problem.code}\0${problem.name}\0${problem.message}`;
  if (seen.has(key)) return;
  seen.add(key);
  problems.push(problem);
}

function sortedRecord<T>(entries: Map<string, T>): Record<string, T> {
  return Object.fromEntries([...entries.entries()].sort(([a], [b]) => (a < b ? -1 : a > b ? 1 : 0))) as Record<string, T>;
}

function normalizedSteps(steps: WorkflowStep[], defaultProfile: string): SnapshotStep[] {
  return steps.map((step, index) => {
    const raw = step as WorkflowStep & { after?: string[] };
    const after = raw.after ?? (index === 0 ? [] : [steps[index - 1].id]);
    const out: SnapshotStep = {
      id: step.id,
      label: step.label,
      skill: step.skill,
      after: [...after],
      confirm: step.confirm,
      writes: step.writes,
      conversation: step.conversation,
      profiles: step.profiles === undefined ? [defaultProfile] : [...step.profiles],
    };
    if (step.onFail !== undefined) out.onFail = step.onFail;
    if (step.maxRetries !== undefined) out.maxRetries = step.maxRetries;
    if (step.verify !== undefined) out.verify = step.verify;
    return out;
  });
}

export function buildRunSnapshot(input: RunSnapshotInput, sources: RunSnapshotSources): RunSnapshotResult {
  const lookup = sources.workflow(input.workflowName, input.projectId);
  if (lookup.kind === 'not_found') {
    return {
      ok: false,
      problems: [{ stepId: null, code: 'workflow_not_found', name: input.workflowName, message: `Workflow "${input.workflowName}" was not found` }],
    };
  }
  if (lookup.kind === 'broken') {
    return {
      ok: false,
      problems: [{
        stepId: null,
        code: 'workflow_broken',
        name: input.workflowName,
        message: `Workflow "${input.workflowName}" is broken: ${lookup.problem.reason}`,
      }],
    };
  }

  const loaded = lookup.loaded;
  const problems: RunSnapshotProblem[] = [];
  const seen = new Set<string>();
  const steps = normalizedSteps(loaded.workflow.steps, input.defaultProfile);

  const profiles = new Map<string, SnapshotProfile>();
  const profileCache = new Map<string, ExecutionProfile | null>();
  for (const step of steps) {
    for (const name of step.profiles) {
      if (!profileCache.has(name)) profileCache.set(name, sources.profile(name));
      const profile = profileCache.get(name) ?? null;
      if (profile === null) {
        addProblem(problems, seen, {
          stepId: step.id,
          code: 'profile_not_found',
          name,
          message: `Execution profile "${name}" was not found`,
        });
        continue;
      }
      if (!profiles.has(name)) {
        profiles.set(name, {
          harness: profile.harness,
          model: profile.model,
          effort: profile.effort,
          permissionMode: profile.permissionMode,
          extraArgs: [...profile.extraArgs],
          id: profile.id,
          rev: profile.rev,
        });
      }
    }
  }

  const runSteps = steps.filter((step) => step.conversation === 'run');
  let firstRun: { stepId: string; harness: string; profileName: string } | null = null;
  for (const step of runSteps) {
    if (step.profiles.length !== 1) {
      addProblem(problems, seen, {
        stepId: step.id,
        code: 'conversation_profiles',
        name: step.id,
        message: `Step "${step.id}" continues the run conversation and must use exactly one execution profile`,
      });
      continue;
    }
    const profileName = step.profiles[0];
    const profile = profiles.get(profileName);
    if (!profile) continue;
    if (firstRun === null) {
      firstRun = { stepId: step.id, harness: profile.harness, profileName };
      continue;
    }
    if (profile.harness !== firstRun.harness) {
      addProblem(problems, seen, {
        stepId: step.id,
        code: 'conversation_profiles',
        name: profileName,
        message: `Step "${step.id}" uses harness "${profile.harness}" but step "${firstRun.stepId}" in the run conversation uses "${firstRun.harness}"`,
      });
    }
  }

  const skillCache = new Map<string, StepSkillOutcome>();
  const skills = new Map<string, SnapshotSkill>();
  const loadSkill = (name: string): StepSkillOutcome => {
    const skill = sources.skill(name);
    if (skill.kind === 'not_found') {
      return { ok: false, problems: [{ code: 'skill_not_found', name, message: `Skill "${name}" was not found` }] };
    }
    if (skill.kind === 'broken') {
      return { ok: false, problems: [{ code: 'skill_broken', name, message: `Skill "${name}" is broken: ${skill.message}` }] };
    }
    if (skill.kind === 'unreadable') {
      return { ok: false, problems: [{ code: 'skill_unreadable', name, message: `Skill "${name}" cannot be read: ${skill.message}` }] };
    }
    const bodyBytes = Buffer.byteLength(skill.body, 'utf8');
    const read = readSkillFiles(skill.dir, {
      maxFiles: MAX_SKILL_SNAPSHOT_FILES,
      maxBytes: MAX_SKILL_SNAPSHOT_BYTES,
      bodyBytes,
    });
    if (!read.ok) {
      return {
        ok: false,
        problems: read.problems.map((problem) => ({
          code: problem.code,
          name,
          message: problem.path
            ? `Skill "${name}" file "${problem.path}": ${problem.message}`
            : `Skill "${name}": ${problem.message}`,
        })),
      };
    }
    return { ok: true, skill: { layer: skill.layer, body: skill.body, files: read.files } };
  };

  for (const step of steps) {
    let outcome = skillCache.get(step.skill);
    if (!outcome) {
      outcome = loadSkill(step.skill);
      skillCache.set(step.skill, outcome);
    }
    if (!outcome.ok) {
      for (const problem of outcome.problems) addProblem(problems, seen, { stepId: step.id, ...problem });
      continue;
    }
    skills.set(step.skill, outcome.skill);
  }

  const moduleCache = new Map<string, string | null>();
  const modules = new Map<string, string>();
  for (const step of steps) {
    const outcome = skillCache.get(step.skill);
    if (!outcome?.ok) continue;
    for (const moduleName of extractModuleNames(outcome.skill.body)) {
      if (!moduleCache.has(moduleName)) moduleCache.set(moduleName, sources.module(moduleName));
      const content = moduleCache.get(moduleName) ?? null;
      if (content === null) {
        addProblem(problems, seen, {
          stepId: step.id,
          code: 'module_not_found',
          name: moduleName,
          message: `Prompt module "${moduleName}" was not found (used by skill "${step.skill}")`,
        });
        continue;
      }
      modules.set(moduleName, content);
    }
  }

  if (problems.length > 0) return { ok: false, problems };

  const snapshot: WorkflowRunSnapshot = {
    format: RUN_SNAPSHOT_FORMAT,
    workflow: {
      name: loaded.workflow.name,
      layer: loaded.layer,
      version: loaded.version,
      label: loaded.workflow.label,
    },
    steps,
    profiles: sortedRecord(profiles),
    skills: sortedRecord(skills),
    modules: sortedRecord(modules),
    target: structuredClone(input.target),
  };

  if (Buffer.byteLength(JSON.stringify(snapshot), 'utf8') > MAX_RUN_SNAPSHOT_BYTES) {
    return {
      ok: false,
      problems: [{
        stepId: null,
        code: 'too_large',
        name: loaded.workflow.name,
        message: `Snapshot is over the ${MAX_RUN_SNAPSHOT_BYTES} byte limit`,
      }],
    };
  }
  return { ok: true, snapshot };
}
