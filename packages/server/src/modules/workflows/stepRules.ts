import type { WorkflowConversation } from './Workflow';

/** The fields of a step that the workflow definition rules look at. */
export interface StepRuleInput {
  id: string;
  after?: string[];
  confirm: boolean;
  writes: boolean;
  conversation: WorkflowConversation;
  profiles?: string[];
  onFail?: string;
  maxRetries?: number;
}

export interface StepRuleFieldNames {
  onFail: string;
  maxRetries: string;
}

export interface StepRuleIssue {
  message: string;
  path: (string | number)[];
}

const DEFAULT_FIELD_NAMES: StepRuleFieldNames = { onFail: 'onFail', maxRetries: 'maxRetries' };

interface StepDependencies {
  /** The step each id names (its first use); checked against the steps written above when the id is used. */
  idIndex: Map<string, number>;
  /** For each step, the steps reachable by following `after` (its ancestors). */
  ancestors: Set<string>[];
}

type AddIssue = (issue: StepRuleIssue) => void;

/** For each step id, the steps reached by following `after`. A step named in `after` but not written above is ignored. */
export function collectAncestors(steps: readonly { id: string; after: readonly string[] }[]): Map<string, Set<string>> {
  const ancestors = new Map<string, Set<string>>();
  for (const step of steps) {
    const reached = new Set<string>();
    for (const dep of step.after) {
      const earlier = ancestors.get(dep);
      if (earlier === undefined) continue;
      reached.add(dep);
      for (const id of earlier) reached.add(id);
    }
    ancestors.set(step.id, reached);
  }
  return ancestors;
}

function checkDuplicateIds(steps: readonly StepRuleInput[], addIssue: AddIssue): { idIndex: Map<string, number>; hasDuplicate: boolean } {
  const idIndex = new Map<string, number>();
  let hasDuplicate = false;
  steps.forEach((step, i) => {
    const earlier = idIndex.get(step.id);
    if (earlier !== undefined) {
      hasDuplicate = true;
      addIssue({
        message: `duplicate step id "${step.id}" (already used by steps[${earlier}])`,
        path: ['steps', i, 'id'],
      });
      return;
    }
    idIndex.set(step.id, i);
  });
  return { idIndex, hasDuplicate };
}

function resolveStepDependencies(
  steps: readonly StepRuleInput[],
  idIndex: Map<string, number>,
  addIssue: AddIssue,
): StepDependencies {
  // Omitted `after` means the step just above (the first step starts at the beginning); an explicit [] is the start too.
  const deps: string[][] = steps.map((step, i) => step.after ?? (i === 0 ? [] : [steps[i - 1].id]));
  steps.forEach((_step, i) => {
    const seen = new Set<string>();
    deps[i].forEach((dep, j) => {
      if (seen.has(dep)) {
        addIssue({ message: `duplicate step "${dep}" in after`, path: ['steps', i, 'after', j] });
      }
      seen.add(dep);
      const idx = idIndex.get(dep);
      if (idx === undefined || idx >= i) {
        addIssue({ message: `"${dep}" must be a step written above this one`, path: ['steps', i, 'after', j] });
      }
    });
  });

  const byId = collectAncestors(steps.map((step, i) => ({ id: step.id, after: deps[i] })));
  return { idIndex, ancestors: steps.map((step) => byId.get(step.id)!) };
}

function hasConfirmAncestor(i: number, steps: readonly StepRuleInput[], deps: StepDependencies): boolean {
  for (const id of deps.ancestors[i]) {
    const idx = deps.idIndex.get(id);
    if (idx !== undefined && idx < i && steps[idx].confirm) return true;
  }
  return false;
}

function checkProfiles(step: StepRuleInput, i: number, addIssue: AddIssue): void {
  if (step.profiles === undefined) return;
  if (step.profiles.length >= 2) {
    if (step.conversation !== 'new') {
      addIssue({ message: 'two or more profiles need conversation = "new"', path: ['steps', i, 'conversation'] });
    }
    if (step.writes) {
      addIssue({ message: 'two or more profiles cannot have writes = true', path: ['steps', i, 'writes'] });
    }
  }
  const seen = new Set<string>();
  step.profiles.forEach((profile, j) => {
    if (seen.has(profile)) {
      addIssue({ message: `duplicate profile "${profile}"`, path: ['steps', i, 'profiles', j] });
    }
    seen.add(profile);
  });
}

function areParallel(steps: readonly StepRuleInput[], deps: StepDependencies, i: number, j: number): boolean {
  const a = steps[i].id;
  const b = steps[j].id;
  return !deps.ancestors[i].has(b) && !deps.ancestors[j].has(a);
}

/** Steps neither of which is before the other (in `after`): they run at the same time. */
function checkParallelSteps(steps: readonly StepRuleInput[], deps: StepDependencies, addIssue: AddIssue): void {
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      if (!areParallel(steps, deps, i, j)) continue;
      const a = steps[i];
      const b = steps[j];
      if (a.writes && b.writes) {
        addIssue({ message: `parallel with "${a.id}": both have writes = true`, path: ['steps', j, 'writes'] });
      }
      if (a.conversation === 'run' && b.conversation === 'run') {
        addIssue({
          message: `parallel with "${a.id}": both use conversation = "run" (set one to "new")`,
          path: ['steps', j, 'conversation'],
        });
      }
    }
  }
}

/**
 * The step rules shared by workflow definitions (TOML) and stored run snapshots.
 * Returns every issue in the order the definition parser reports them.
 */
export function checkStepRules(
  steps: readonly StepRuleInput[],
  fields: StepRuleFieldNames = DEFAULT_FIELD_NAMES,
): StepRuleIssue[] {
  const issues: StepRuleIssue[] = [];
  const addIssue: AddIssue = (issue) => issues.push(issue);

  const { idIndex, hasDuplicate } = checkDuplicateIds(steps, addIssue);
  // Checks that walk `after` into step connections are meaningless while two steps share an id (only noise).
  const deps = hasDuplicate ? undefined : resolveStepDependencies(steps, idIndex, addIssue);

  steps.forEach((step, i) => {
    if (step.maxRetries !== undefined && step.onFail === undefined) {
      addIssue({ message: `${fields.maxRetries} needs ${fields.onFail}`, path: ['steps', i, fields.maxRetries] });
    }
    if (deps !== undefined) {
      if (step.onFail !== undefined && !deps.ancestors[i].has(step.onFail)) {
        addIssue({
          message: `"${step.onFail}" is not an earlier step reachable through after`,
          path: ['steps', i, fields.onFail],
        });
      }
      if (step.writes && !hasConfirmAncestor(i, steps, deps)) {
        addIssue({
          message: 'writes = true needs a confirm = true step before it (reachable through after)',
          path: ['steps', i, 'writes'],
        });
      }
    }
    checkProfiles(step, i, addIssue);
  });

  if (deps !== undefined) checkParallelSteps(steps, deps, addIssue);
  return issues;
}
