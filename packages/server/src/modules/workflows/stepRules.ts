import type { WorkflowConversation } from './Workflow';
import { countAnswerCombinations, enumerateRoutes, MAX_ANSWER_COMBINATIONS, type WorkflowRoute } from './workflowRoutes';

/** The fields of a step that the workflow definition rules look at. */
export interface StepRuleInput {
  id: string;
  kind?: string;
  after?: string[];
  confirm: boolean;
  writes?: boolean;
  conversation?: WorkflowConversation;
  count?: number;
  profiles?: string[];
  onFail?: string;
  maxRetries?: number;
  when?: Record<string, string>;
  /** Present on an `evaluate` step. */
  choices?: string[];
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
  /** For each step, its `after` (the step above when omitted). */
  after: string[][];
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

function runTogether(routes: readonly WorkflowRoute[], a: string, b: string): boolean {
  return routes.some((route) => route.running.has(a) && route.running.has(b));
}

/** Step ids with at least one incomparable peer that some route runs too. */
export function parallelStepIds(
  steps: readonly { id: string; after: readonly string[]; when?: Record<string, string>; choices?: string[] }[],
): Set<string> {
  const ancestors = collectAncestors(steps);
  const routes = enumerateRoutes(steps);
  const parallel = new Set<string>();
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      const a = steps[i].id;
      const b = steps[j].id;
      if (!ancestors.get(a)!.has(b) && !ancestors.get(b)!.has(a) && runTogether(routes, a, b)) {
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
  return { idIndex, after: deps, ancestors: steps.map((step) => byId.get(step.id)!) };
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

function checkChoices(steps: readonly StepRuleInput[], addIssue: AddIssue): void {
  steps.forEach((step, i) => {
    step.choices?.forEach((choice, j) => {
      if (step.choices!.indexOf(choice) !== j) {
        addIssue({ message: `duplicate choice "${choice}"`, path: ['steps', i, 'choices', j] });
      }
    });
  });
}

/** Whether every `when` names an `evaluate` step of the step's `after` and one of its answers. */
function checkWhen(steps: readonly StepRuleInput[], deps: StepDependencies, addIssue: AddIssue): boolean {
  let valid = true;
  steps.forEach((step, i) => {
    for (const [id, value] of Object.entries(step.when ?? {})) {
      const refuse = (message: string): void => {
        valid = false;
        addIssue({ message, path: ['steps', i, 'when', id] });
      };
      const index = deps.after[i].includes(id) ? deps.idIndex.get(id) : undefined;
      if (index === undefined) {
        refuse(`"${id}" is not a step in this step's after`);
        continue;
      }
      const { kind, choices } = steps[index];
      if (kind !== 'evaluate') refuse(`"${id}" is not an evaluate step`);
      // Answers that could not be read are reported on the step that names them; no route can be told without them.
      else if (choices === undefined) valid = false;
      else if (!choices.includes(value)) refuse(`"${value}" is not one of the choices of "${id}" (${choices.join(', ')})`);
    }
  });
  return valid;
}

/** Null when the routes cannot be told: what is checked along them is left until that is put right. */
function routesOf(steps: readonly StepRuleInput[], deps: StepDependencies, addIssue: AddIssue): WorkflowRoute[] | null {
  const validWhen = checkWhen(steps, deps, addIssue);
  const count = countAnswerCombinations(steps);
  if (count > MAX_ANSWER_COMBINATIONS) {
    const over = steps.findIndex((_step, i) => countAnswerCombinations(steps.slice(0, i + 1)) > MAX_ANSWER_COMBINATIONS);
    addIssue({
      message: `the answers of the evaluate steps make ${count} combinations; ${MAX_ANSWER_COMBINATIONS} at most`,
      path: ['steps', over, 'choices'],
    });
    return null;
  }
  return validWhen ? enumerateRoutes(steps.map((step, i) => ({ ...step, after: deps.after[i] }))) : null;
}

/** One route, to name it in an issue: ` (when size = small)`. Empty for a workflow without answers. */
function describeRoute({ answers }: WorkflowRoute): string {
  return answers.size === 0 ? '' : ` (when ${[...answers].map(([id, choice]) => `${id} = ${choice}`).join(', ')})`;
}

/** One issue for each thing wrong with a step, with one route as the example. */
function checkStepAlongRoutes(
  steps: readonly StepRuleInput[],
  i: number,
  deps: StepDependencies,
  routes: readonly WorkflowRoute[],
  onFailField: string,
  addIssue: AddIssue,
): void {
  const step = steps[i];
  const running = routes.filter((route) => route.running.has(step.id));
  const { onFail } = step;
  if (onFail !== undefined && deps.ancestors[i].has(onFail)) {
    const skipped = running.find((route) => !route.running.has(onFail));
    if (skipped) {
      addIssue({ message: `"${onFail}" is skipped while this step runs${describeRoute(skipped)}`, path: ['steps', i, onFailField] });
    }
  }
  if (step.writes && hasConfirmAncestor(i, steps, deps)) {
    const confirms = [...deps.ancestors[i]].filter((id) => steps[deps.idIndex.get(id)!].confirm);
    const unconfirmed = running.find((route) => !confirms.some((id) => route.running.has(id)));
    if (unconfirmed) {
      addIssue({
        message: `writes = true needs a confirm = true step that runs before it${describeRoute(unconfirmed)}`,
        path: ['steps', i, 'writes'],
      });
    }
  }
}

function checkAlwaysSkipped(steps: readonly StepRuleInput[], deps: StepDependencies, routes: readonly WorkflowRoute[], addIssue: AddIssue): void {
  const ran = new Set(routes.flatMap((route) => [...route.running]));
  steps.forEach((step, i) => {
    // What only follows from a step before it that never runs is reported there.
    const follows = (deps.after[i].length > 0 && deps.after[i].every((id) => !ran.has(id)))
      || Object.keys(step.when ?? {}).some((id) => !ran.has(id));
    if (!ran.has(step.id) && !follows) {
      addIssue({ message: 'no combination of answers runs this step', path: ['steps', i, 'when'] });
    }
  });
}

/** Steps neither of which is before the other (in `after`), and that some route runs together: they run at the same time. */
function checkParallelSteps(steps: readonly StepRuleInput[], deps: StepDependencies, routes: readonly WorkflowRoute[], addIssue: AddIssue): void {
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      if (!areParallel(steps, deps, i, j) || !runTogether(routes, steps[i].id, steps[j].id)) continue;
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
  checkChoices(steps, addIssue);
  const routes = deps === undefined ? null : routesOf(steps, deps, addIssue);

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
    if (deps !== undefined && routes !== null) checkStepAlongRoutes(steps, i, deps, routes, fields.onFail, addIssue);
    checkPartners(step, i, form, addIssue);
  });

  if (deps !== undefined && routes !== null) {
    checkAlwaysSkipped(steps, deps, routes, addIssue);
    checkParallelSteps(steps, deps, routes, addIssue);
  }
  return issues;
}
