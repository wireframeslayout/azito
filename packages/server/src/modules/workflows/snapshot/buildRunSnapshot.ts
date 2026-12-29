import { sanitizeDiscoveredRemoteUrl } from '../../../shared/sanitizeDiscoveredRemoteUrl';
import type { ExecutionProfile } from '../../profiles/ExecutionProfile';
import type { WorkflowLookup } from '../WorkflowLoader';
import type { WorkflowStep } from '../Workflow';
import { stepKindRule } from '../stepKindRules';
import { parseRunSnapshot } from './fingerprint';
import { readSkillFiles } from './readSkillFiles';
import {
  MAX_RUN_SNAPSHOT_BYTES,
  MAX_SKILL_SNAPSHOT_BYTES,
  MAX_SKILL_SNAPSHOT_FILES,
  RUN_SNAPSHOT_FORMAT,
  moduleNamesIn,
  type RunTarget,
  type SnapshotProfile,
  type SnapshotStep,
  type SnapshotSkill,
  type WorkflowRunSnapshot,
} from './RunSnapshotContent';

export type SkillLookup =
  | { kind: 'found'; layer: string; body: string; dir: string }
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
  | 'conversation_profiles'
  | 'target_invalid';

export interface RunSnapshotProblem {
  stepId: string | null;
  code: RunSnapshotProblemCode;
  name: string;
  message: string;
}

export type RunSnapshotResult = { ok: true; snapshot: WorkflowRunSnapshot } | { ok: false; problems: RunSnapshotProblem[] };

interface SkillProblem {
  code: RunSnapshotProblemCode;
  name: string;
  message: string;
}

interface LoadedSkill {
  skill: SnapshotSkill | null;
  /** The skill body is kept even when reading its files failed, so its module references are still checked. */
  body: string | null;
  problems: SkillProblem[];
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

function skillName(step: WorkflowStep): string | null {
  const rule = stepKindRule(step.kind);
  if (!rule?.skillField) return null;
  const value = (step as unknown as Record<string, unknown>)[rule.skillField];
  return typeof value === 'string' ? value : null;
}

export function buildRunSnapshot(input: RunSnapshotInput, sources: RunSnapshotSources): RunSnapshotResult {
  const target = structuredClone(input.target);
  let targetProblem: RunSnapshotProblem | null = null;
  if (target.repository !== null) {
    const url = sanitizeDiscoveredRemoteUrl(target.repository.url);
    if (url === null) {
      targetProblem = {
        stepId: null,
        code: 'target_invalid',
        name: input.workflowName,
        message: 'Repository URL is not a valid URL',
      };
    } else {
      target.repository.url = url;
    }
  }

  const lookup = sources.workflow(input.workflowName, input.projectId);
  if (lookup.kind === 'not_found') {
    return {
      ok: false,
      problems: [
        { stepId: null, code: 'workflow_not_found', name: input.workflowName, message: `Workflow "${input.workflowName}" was not found` },
        ...(targetProblem === null ? [] : [targetProblem]),
      ],
    };
  }
  if (lookup.kind === 'broken') {
    return {
      ok: false,
      problems: [
        {
          stepId: null,
          code: 'workflow_broken',
          name: input.workflowName,
          message: `Workflow "${input.workflowName}" is broken: ${lookup.problem.reason}`,
        },
        ...(targetProblem === null ? [] : [targetProblem]),
      ],
    };
  }

  const loaded = lookup.loaded;
  const problems: RunSnapshotProblem[] = [];
  const seen = new Set<string>();
  if (targetProblem !== null) addProblem(problems, seen, targetProblem);
  const workflowSteps = loaded.workflow.steps;
  const steps: SnapshotStep[] = workflowSteps.map((step) => {
    const rule = stepKindRule(step.kind);
    if (!rule) throw new Error(`Unknown workflow step kind "${step.kind}" after workflow validation`);
    return rule.toSnapshot(step, input.defaultProfile);
  });
  const profilesByStep = workflowSteps.map((step) => stepKindRule(step.kind)!.profileNames(step, input.defaultProfile));

  const profiles = new Map<string, SnapshotProfile>();
  const profileCache = new Map<string, ExecutionProfile | null>();
  for (let index = 0; index < steps.length; index++) {
    const step = steps[index];
    for (const name of profilesByStep[index]) {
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

  const runSteps = workflowSteps.map((step, index) => ({ step, profileNames: profilesByStep[index] }))
    .filter(({ step }) => stepKindRule(step.kind)!.conversation(step) === 'run');
  let firstRun: { stepId: string; harness: string; profileName: string } | null = null;
  for (const { step, profileNames } of runSteps) {
    if (profileNames.length !== 1) {
      addProblem(problems, seen, {
        stepId: step.id,
        code: 'conversation_profiles',
        name: step.id,
        message: `Step "${step.id}" continues the run conversation and must use exactly one execution profile`,
      });
      continue;
    }
    const profileName = profileNames[0];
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

  const skillCache = new Map<string, LoadedSkill>();
  const skills = new Map<string, SnapshotSkill>();
  const loadSkill = (name: string): LoadedSkill => {
    const skill = sources.skill(name);
    if (skill.kind === 'not_found') {
      return { skill: null, body: null, problems: [{ code: 'skill_not_found', name, message: `Skill "${name}" was not found` }] };
    }
    if (skill.kind === 'broken') {
      return { skill: null, body: null, problems: [{ code: 'skill_broken', name, message: `Skill "${name}" is broken: ${skill.message}` }] };
    }
    if (skill.kind === 'unreadable') {
      return { skill: null, body: null, problems: [{ code: 'skill_unreadable', name, message: `Skill "${name}" cannot be read: ${skill.message}` }] };
    }
    const bodyBytes = Buffer.byteLength(skill.body, 'utf8');
    const read = readSkillFiles(skill.dir, {
      maxFiles: MAX_SKILL_SNAPSHOT_FILES,
      maxBytes: MAX_SKILL_SNAPSHOT_BYTES,
      bodyBytes,
    });
    if (!read.ok) {
      return {
        skill: null,
        body: skill.body,
        problems: read.problems.map((problem) => ({
          code: problem.code,
          name,
          message: problem.path
            ? `Skill "${name}" file "${problem.path}": ${problem.message}`
            : `Skill "${name}": ${problem.message}`,
        })),
      };
    }
    return {
      skill: { layer: skill.layer, body: skill.body, files: read.files },
      body: skill.body,
      problems: [],
    };
  };

  for (let index = 0; index < workflowSteps.length; index++) {
    const step = workflowSteps[index];
    const name = skillName(step);
    if (name === null) continue;
    let outcome = skillCache.get(name);
    if (!outcome) {
      outcome = loadSkill(name);
      skillCache.set(name, outcome);
    }
    for (const problem of outcome.problems) addProblem(problems, seen, { stepId: step.id, ...problem });
    if (outcome.skill !== null) skills.set(name, outcome.skill);
  }

  const moduleCache = new Map<string, string | null>();
  const modules = new Map<string, string>();
  for (const step of workflowSteps) {
    const name = skillName(step);
    if (name === null) continue;
    const outcome = skillCache.get(name);
    if (!outcome || outcome.body === null) continue;
    for (const moduleName of moduleNamesIn(outcome.body)) {
      if (!moduleCache.has(moduleName)) moduleCache.set(moduleName, sources.module(moduleName));
      const content = moduleCache.get(moduleName) ?? null;
      if (content === null) {
        addProblem(problems, seen, {
          stepId: step.id,
          code: 'module_not_found',
          name: moduleName,
          message: `Prompt module "${moduleName}" was not found (used by skill "${name}")`,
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
    target,
  };

  const serialized = JSON.stringify(snapshot);
  if (Buffer.byteLength(serialized, 'utf8') > MAX_RUN_SNAPSHOT_BYTES) {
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
  return { ok: true, snapshot: parseRunSnapshot(serialized) };
}
