import type { WorkflowConversation } from './Workflow';

/** The fields of a step that the workflow definition rules look at. */
export interface StepRuleInput {
  id: string;
  after?: string[];
  confirm: boolean;
  writes?: boolean;
  conversation?: WorkflowConversation;
  count?: number;
  profiles?: string[];
  onFail?: string;
  maxRetries?: number;
}

/**
 * Where the steps come from. A definition writes `on_fail` / `max_retries` and names each profile once; a run snapshot
 * writes `onFail` / `maxRetries` and holds a `count` as that many times the same name.
 */
export type StepRuleForm = 'definition' | 'snapshot';

export interface StepRuleIssue {
  message: string;
  path: (string | number)[];
}

const FIELD_NAMES: Record<StepRuleForm, { onFail: string; maxRetries: string }> = {
  definition: { onFail: 'on_fail', maxRetries: 'max_retries' },
  snapshot: { onFail: 'onFail', maxRetries: 'maxRetries' },
};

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

/** Step ids with at least one incomparable peer in the workflow graph. */
export function parallelStepIds(steps: readonly { id: string; after: readonly string[] }[]): Set<string> {
  const ancestors = collectAncestors(steps);
  const parallel = new Set<string>();
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      const a = steps[i].id;
      const b = steps[j].id;
      if (!ancestors.get(a)!.has(b) && !ancestors.get(b)!.has(a)) {
        parallel.add(a);
        parallel.add(b);
      }
    }
  }
  return parallel;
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

/** How many partners a step asks. */
function checkPartners(step: StepRuleInput, i: number, form: StepRuleForm, addIssue: AddIssue): void {
  const count = step.count ?? 1;
  const named = step.profiles?.length ?? 1;
  if (count >= 2 && named >= 2) {
    addIssue({ message: 'count of 2 or more cannot be used with two or more profiles', path: ['steps', i, 'count'] });
  }
  if (Math.max(count, named) >= 2) {
    const byCount = count >= 2;
    if (step.conversation !== undefined && step.conversation !== 'new') {
      const subject = byCount ? 'count of 2 or more needs' : 'two or more profiles need';
      addIssue({ message: `${subject} conversation = "new"`, path: ['steps', i, 'conversation'] });
    }
    if (step.writes) {
      const subject = byCount ? 'count of 2 or more' : 'two or more profiles';
      addIssue({ message: `${subject} cannot have writes = true`, path: ['steps', i, 'writes'] });
    }
  }
  if (step.profiles !== undefined) checkRepeatedProfiles(step.profiles, i, form, addIssue);
}

function checkRepeatedProfiles(profiles: readonly string[], i: number, form: StepRuleForm, addIssue: AddIssue): void {
  if (form === 'snapshot' && new Set(profiles).size === 1) return;
  const seen = new Set<string>();
  profiles.forEach((profile, j) => {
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
      if (a.writes === true || b.writes === true) {
        const writerIndex = a.writes ? i : j;
        const otherId = a.writes ? b.id : a.id;
        addIssue({ message: `parallel with "${otherId}": writes = true cannot run in parallel`, path: ['steps', writerIndex, 'writes'] });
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
export function checkStepRules(steps: readonly StepRuleInput[], form: StepRuleForm): StepRuleIssue[] {
  const fields = FIELD_NAMES[form];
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
    checkPartners(step, i, form, addIssue);
  });

  if (deps !== undefined) checkParallelSteps(steps, deps, addIssue);
  return issues;
}
