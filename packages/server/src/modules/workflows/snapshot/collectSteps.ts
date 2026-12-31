// Takes the steps of one workflow into a snapshot, with the profiles, skills and modules they need. One collector serves
// every workflow of a snapshot, so that each of those is read and held once.
import type { ExecutionProfile } from '../../profiles/ExecutionProfile';
import { stepKindRule } from '../stepKindRules';
import type { WorkflowStep } from '../Workflow';
import type { RunSnapshotProblem, RunSnapshotProblemCode, RunSnapshotSources } from './snapshotSourceTypes';
import { readSkillFiles } from './readSkillFiles';
import {
  MAX_SKILL_SNAPSHOT_BYTES,
  MAX_SKILL_SNAPSHOT_FILES,
  moduleNamesIn,
  type SnapshotProfile,
  type SnapshotSkill,
  type SnapshotStep,
} from './RunSnapshotContent';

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

type Report = (problem: RunSnapshotProblem) => void;

export class SnapshotCollector {
  readonly profiles = new Map<string, SnapshotProfile>();
  readonly skills = new Map<string, SnapshotSkill>();
  readonly modules = new Map<string, string>();
  private readonly profileCache = new Map<string, ExecutionProfile | null>();
  private readonly skillCache = new Map<string, LoadedSkill>();
  private readonly moduleCache = new Map<string, string | null>();

  constructor(private readonly sources: RunSnapshotSources, private readonly defaultProfile: string) {}

  /** The steps as the snapshot holds them; what they need is kept here, and what is missing is reported. */
  add(workflowSteps: readonly WorkflowStep[], report: Report): SnapshotStep[] {
    const steps = workflowSteps.map((step) => {
      const rule = stepKindRule(step.kind);
      if (!rule) throw new Error(`Unknown workflow step kind "${step.kind}" after workflow validation`);
      return rule.toSnapshot(step, this.defaultProfile);
    });
    const profilesByStep = workflowSteps.map((step) => stepKindRule(step.kind)!.profileNames(step, this.defaultProfile));
    this.addProfiles(steps, profilesByStep, report);
    this.checkRunConversation(workflowSteps, profilesByStep, report);
    this.addSkills(workflowSteps, report);
    this.addModules(workflowSteps, report);
    return steps;
  }

  private addProfiles(steps: readonly SnapshotStep[], profilesByStep: string[][], report: Report): void {
    steps.forEach((step, index) => {
      for (const name of profilesByStep[index]) {
        if (!this.profileCache.has(name)) this.profileCache.set(name, this.sources.profile(name));
        const profile = this.profileCache.get(name) ?? null;
        if (profile === null) {
          report({ stepId: step.id, code: 'profile_not_found', name, message: `Execution profile "${name}" was not found` });
          continue;
        }
        if (!this.profiles.has(name)) {
          this.profiles.set(name, {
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
    });
  }

  /** The steps of one run that continue its conversation have one profile each, of one harness. */
  private checkRunConversation(workflowSteps: readonly WorkflowStep[], profilesByStep: string[][], report: Report): void {
    const runSteps = workflowSteps.map((step, index) => ({ step, profileNames: profilesByStep[index] }))
      .filter(({ step }) => stepKindRule(step.kind)!.conversation(step) === 'run');
    let firstRun: { stepId: string; harness: string } | null = null;
    for (const { step, profileNames } of runSteps) {
      if (profileNames.length !== 1) {
        report({
          stepId: step.id,
          code: 'conversation_profiles',
          name: step.id,
          message: `Step "${step.id}" continues the run conversation and must use exactly one execution profile`,
        });
        continue;
      }
      const profileName = profileNames[0];
      const profile = this.profiles.get(profileName);
      if (!profile) continue;
      if (firstRun === null) {
        firstRun = { stepId: step.id, harness: profile.harness };
        continue;
      }
      if (profile.harness !== firstRun.harness) {
        report({
          stepId: step.id,
          code: 'conversation_profiles',
          name: profileName,
          message: `Step "${step.id}" uses harness "${profile.harness}" but step "${firstRun.stepId}" in the run conversation uses "${firstRun.harness}"`,
        });
      }
    }
  }

  private loadSkill(name: string): LoadedSkill {
    const skill = this.sources.skill(name);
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
  }

  private addSkills(workflowSteps: readonly WorkflowStep[], report: Report): void {
    for (const step of workflowSteps) {
      const name = stepKindRule(step.kind)!.skillName(step);
      if (name === null) continue;
      let outcome = this.skillCache.get(name);
      if (!outcome) {
        outcome = this.loadSkill(name);
        this.skillCache.set(name, outcome);
      }
      for (const problem of outcome.problems) report({ stepId: step.id, ...problem });
      if (outcome.skill !== null) this.skills.set(name, outcome.skill);
    }
  }

  private addModules(workflowSteps: readonly WorkflowStep[], report: Report): void {
    for (const step of workflowSteps) {
      const rule = stepKindRule(step.kind)!;
      const name = rule.skillName(step);
      const text = name === null ? rule.ownText(step) : this.skillCache.get(name)?.body ?? null;
      if (text === null) continue;
      for (const moduleName of moduleNamesIn(text)) {
        if (!this.moduleCache.has(moduleName)) this.moduleCache.set(moduleName, this.sources.module(moduleName));
        const content = this.moduleCache.get(moduleName) ?? null;
        if (content === null) {
          report({
            stepId: step.id,
            code: 'module_not_found',
            name: moduleName,
            message: `Prompt module "${moduleName}" was not found (used by ${name === null ? `step "${step.id}"` : `skill "${name}"`})`,
          });
          continue;
        }
        this.modules.set(moduleName, content);
      }
    }
  }
}
