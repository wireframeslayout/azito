// smol-toml is ESM-only; static import fails tsc under Node16/CJS resolution.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parse } = require('smol-toml') as { parse: (raw: string) => Record<string, unknown> };
import { z } from 'zod';
import {
  WORKFLOW_CONVERSATIONS,
  WORKFLOW_EVENTS,
  WORKFLOW_INPUT_KINDS,
  WORKFLOW_RUN_EACH,
  WORKFLOW_TRIGGER_KINDS,
  WORKFLOW_VERIFY_KINDS,
  WORKFLOW_WHEN_WAITING,
  type Workflow,
  type WorkflowEvent,
  type WorkflowInputKind,
  type WorkflowStep,
} from './Workflow';

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const LABEL_MAX_CHARS = 200;
const DESCRIPTION_MAX_CHARS = 1000;
const EXAMPLE_MAX_CHARS = 1000;
const STEPS_MAX = 50;

const stepSchema = z.object({
  id: z.string().regex(NAME_PATTERN),
  label: z.string().max(LABEL_MAX_CHARS).optional(),
  skill: z.string().min(1),
  after: z.array(z.string()).optional(),
  confirm: z.boolean().default(false),
  writes: z.boolean().default(false),
  conversation: z.enum(WORKFLOW_CONVERSATIONS).default('run'),
  profiles: z.array(z.string().regex(NAME_PATTERN)).min(1).optional(),
  on_fail: z.string().optional(),
  max_retries: z.number().int().min(1).max(5).optional(),
  verify: z.enum(WORKFLOW_VERIFY_KINDS).optional(),
}).strict();

const inputSchema = z.object({
  kind: z.enum(WORKFLOW_INPUT_KINDS),
  label: z.string().max(LABEL_MAX_CHARS).default(''),
  required: z.boolean().default(false),
  example: z.string().max(EXAMPLE_MAX_CHARS).optional(),
}).strict();

const triggerSchema = z.object({
  allow: z.array(z.enum(WORKFLOW_TRIGGER_KINDS)).min(1).default(['now']),
  default: z.enum(WORKFLOW_TRIGGER_KINDS).default('now'),
  events: z.array(z.string()).default([]),
}).strict();

const targetSchema = z.object({
  many: z.boolean().default(false),
}).strict();

const runSchema = z.object({
  each: z.enum(WORKFLOW_RUN_EACH).default('subthread'),
  when_waiting: z.enum(WORKFLOW_WHEN_WAITING).default('start_next'),
  max_parallel: z.number().int().min(1).default(3),
}).strict();

const baseWorkflowTomlSchema = z.object({
  name: z.string().regex(NAME_PATTERN),
  label: z.string().max(LABEL_MAX_CHARS),
  description: z.string().max(DESCRIPTION_MAX_CHARS).optional(),
  input: inputSchema.optional(),
  trigger: triggerSchema.optional(),
  target: targetSchema.optional(),
  run: runSchema.optional(),
  steps: z.array(stepSchema).min(1).max(STEPS_MAX),
}).strict();

type WorkflowToml = z.infer<typeof baseWorkflowTomlSchema>;
type StepToml = z.infer<typeof stepSchema>;
type TriggerToml = z.infer<typeof triggerSchema>;
type ScheduleToml = z.infer<typeof runSchema>;
type RefineCtx = z.core.$RefinementCtx;

interface StepDependencies {
  /** The step each id names (its first use); checked against the steps written above when the id is used. */
  idIndex: Map<string, number>;
  /** For each step, the steps reachable by following `after` (its ancestors). */
  ancestors: Set<string>[];
}

function checkDuplicateIds(steps: StepToml[], ctx: RefineCtx): { idIndex: Map<string, number>; hasDuplicate: boolean } {
  const idIndex = new Map<string, number>();
  let hasDuplicate = false;
  steps.forEach((step, i) => {
    const earlier = idIndex.get(step.id);
    if (earlier !== undefined) {
      hasDuplicate = true;
      ctx.addIssue({
        code: 'custom',
        message: `duplicate step id "${step.id}" (already used by steps[${earlier}])`,
        path: ['steps', i, 'id'],
      });
      return;
    }
    idIndex.set(step.id, i);
  });
  return { idIndex, hasDuplicate };
}

function resolveStepDependencies(steps: StepToml[], idIndex: Map<string, number>, ctx: RefineCtx): StepDependencies {
  // Omitted `after` means the step just above (the first step starts at the beginning); an explicit [] is the start too.
  const deps: string[][] = steps.map((step, i) => step.after ?? (i === 0 ? [] : [steps[i - 1].id]));
  const ancestors: Set<string>[] = [];

  steps.forEach((_step, i) => {
    const anc = new Set<string>();
    const seen = new Set<string>();
    deps[i].forEach((dep, j) => {
      if (seen.has(dep)) {
        ctx.addIssue({ code: 'custom', message: `duplicate step "${dep}" in after`, path: ['steps', i, 'after', j] });
      }
      seen.add(dep);
      const idx = idIndex.get(dep);
      if (idx === undefined || idx >= i) {
        ctx.addIssue({ code: 'custom', message: `"${dep}" must be a step written above this one`, path: ['steps', i, 'after', j] });
        return;
      }
      anc.add(dep);
      for (const a of ancestors[idx]) anc.add(a);
    });
    ancestors.push(anc);
  });

  return { idIndex, ancestors };
}

function hasConfirmAncestor(i: number, steps: StepToml[], deps: StepDependencies): boolean {
  for (const id of deps.ancestors[i]) {
    const idx = deps.idIndex.get(id);
    if (idx !== undefined && idx < i && steps[idx].confirm) return true;
  }
  return false;
}

function checkProfiles(step: StepToml, i: number, ctx: RefineCtx): void {
  if (step.profiles === undefined) return;
  if (step.profiles.length >= 2) {
    if (step.conversation !== 'new') {
      ctx.addIssue({ code: 'custom', message: 'two or more profiles need conversation = "new"', path: ['steps', i, 'conversation'] });
    }
    if (step.writes) {
      ctx.addIssue({ code: 'custom', message: 'two or more profiles cannot have writes = true', path: ['steps', i, 'writes'] });
    }
  }
  const seen = new Set<string>();
  step.profiles.forEach((profile, j) => {
    if (seen.has(profile)) {
      ctx.addIssue({ code: 'custom', message: `duplicate profile "${profile}"`, path: ['steps', i, 'profiles', j] });
    }
    seen.add(profile);
  });
}

function areParallel(steps: StepToml[], deps: StepDependencies, i: number, j: number): boolean {
  const a = steps[i].id;
  const b = steps[j].id;
  return !deps.ancestors[i].has(b) && !deps.ancestors[j].has(a);
}

/** Steps neither of which is before the other (in `after`): they run at the same time. */
function checkParallelSteps(steps: StepToml[], deps: StepDependencies, ctx: RefineCtx): void {
  for (let i = 0; i < steps.length; i++) {
    for (let j = i + 1; j < steps.length; j++) {
      if (!areParallel(steps, deps, i, j)) continue;
      const a = steps[i];
      const b = steps[j];
      if (a.writes && b.writes) {
        ctx.addIssue({ code: 'custom', message: `parallel with "${a.id}": both have writes = true`, path: ['steps', j, 'writes'] });
      }
      if (a.conversation === 'run' && b.conversation === 'run') {
        ctx.addIssue({
          code: 'custom',
          message: `parallel with "${a.id}": both use conversation = "run" (set one to "new")`,
          path: ['steps', j, 'conversation'],
        });
      }
    }
  }
}

function checkSteps(val: WorkflowToml, ctx: RefineCtx): void {
  const steps = val.steps;
  const { idIndex, hasDuplicate } = checkDuplicateIds(steps, ctx);
  // Checks that walk `after` into step connections are meaningless while two steps share an id (only noise).
  const deps = hasDuplicate ? undefined : resolveStepDependencies(steps, idIndex, ctx);

  steps.forEach((step, i) => {
    if (step.max_retries !== undefined && step.on_fail === undefined) {
      ctx.addIssue({ code: 'custom', message: 'max_retries needs on_fail', path: ['steps', i, 'max_retries'] });
    }
    if (deps !== undefined) {
      if (step.on_fail !== undefined && !deps.ancestors[i].has(step.on_fail)) {
        ctx.addIssue({
          code: 'custom',
          message: `"${step.on_fail}" is not an earlier step reachable through after`,
          path: ['steps', i, 'on_fail'],
        });
      }
      if (step.writes && !hasConfirmAncestor(i, steps, deps)) {
        ctx.addIssue({
          code: 'custom',
          message: 'writes = true needs a confirm = true step before it (reachable through after)',
          path: ['steps', i, 'writes'],
        });
      }
    }
    checkProfiles(step, i, ctx);
  });

  if (deps !== undefined) checkParallelSteps(steps, deps, ctx);
}

function knownEventInput(event: string): WorkflowInputKind | undefined {
  return Object.prototype.hasOwnProperty.call(WORKFLOW_EVENTS, event) ? WORKFLOW_EVENTS[event as WorkflowEvent] : undefined;
}

function checkTrigger(trigger: TriggerToml, inputKind: WorkflowInputKind, ctx: RefineCtx): void {
  if (!trigger.allow.includes(trigger.default)) {
    ctx.addIssue({
      code: 'custom',
      message: `"${trigger.default}" must be one of allow (${trigger.allow.join(', ')})`,
      path: ['trigger', 'default'],
    });
  }
  trigger.allow.forEach((kind, j) => {
    if (trigger.allow.indexOf(kind) !== j) {
      ctx.addIssue({ code: 'custom', message: `duplicate trigger "${kind}" in allow`, path: ['trigger', 'allow', j] });
    }
  });
  if (trigger.allow.includes('event') && trigger.events.length === 0) {
    ctx.addIssue({ code: 'custom', message: 'allow includes "event", so events must name at least one event', path: ['trigger', 'events'] });
  }
  if (trigger.events.length > 0 && !trigger.allow.includes('event')) {
    ctx.addIssue({ code: 'custom', message: 'events can be used only when allow includes "event"', path: ['trigger', 'events'] });
  }
  trigger.events.forEach((event, j) => {
    if (trigger.events.indexOf(event) !== j) {
      ctx.addIssue({ code: 'custom', message: `duplicate event "${event}"`, path: ['trigger', 'events', j] });
    }
    const needed = knownEventInput(event);
    if (needed === undefined) {
      ctx.addIssue({ code: 'custom', message: `unknown event "${event}"`, path: ['trigger', 'events', j] });
      return;
    }
    if (needed !== inputKind) {
      ctx.addIssue({
        code: 'custom',
        message: `event "${event}" needs input.kind = "${needed}" (input.kind is "${inputKind}")`,
        path: ['trigger', 'events', j],
      });
    }
  });
}

const workflowTomlSchema = baseWorkflowTomlSchema.superRefine((val, ctx) => {
  checkSteps(val, ctx);
  const trigger: TriggerToml = val.trigger ?? { allow: ['now'], default: 'now', events: [] };
  checkTrigger(trigger, val.input?.kind ?? 'none', ctx);
});

/** Raw TOML value at a step index, to name the step in an error even when the step itself failed the schema. */
function stepIdAt(raw: unknown, index: number): string | undefined {
  if (typeof raw !== 'object' || raw === null) return undefined;
  const steps = (raw as { steps?: unknown }).steps;
  if (!Array.isArray(steps)) return undefined;
  const step = steps[index];
  if (typeof step !== 'object' || step === null) return undefined;
  const id = (step as { id?: unknown }).id;
  return typeof id === 'string' ? id : undefined;
}

function formatLocation(path: readonly PropertyKey[], raw: unknown): string {
  if (path[0] === 'steps' && typeof path[1] === 'number') {
    const id = stepIdAt(raw, path[1]);
    const head = id !== undefined ? `steps[${path[1]}] (${id})` : `steps[${path[1]}]`;
    const rest = path.slice(2).map(String);
    return rest.length > 0 ? `${head}.${rest.join('.')}` : head;
  }
  return path.length > 0 ? path.map(String).join('.') : '(root)';
}

/** One line per issue, each naming the step (with its id) and the field: `steps[2] (review).on_fail: ...`. */
function formatIssues(issues: readonly { path: readonly PropertyKey[]; message: string }[], raw: unknown): string {
  return issues.map((issue) => `${formatLocation(issue.path, raw)}: ${issue.message}`).join('; ');
}

function toWorkflow(v: WorkflowToml): Workflow {
  const trigger: TriggerToml = v.trigger ?? { allow: ['now'], default: 'now', events: [] };
  const run: ScheduleToml = v.run ?? { each: 'subthread', when_waiting: 'start_next', max_parallel: 3 };

  const steps: WorkflowStep[] = v.steps.map((s, i) => ({
    id: s.id,
    label: s.label ?? s.id,
    skill: s.skill,
    after: s.after ?? (i === 0 ? [] : [v.steps[i - 1].id]),
    confirm: s.confirm,
    writes: s.writes,
    conversation: s.conversation,
    ...(s.profiles !== undefined && { profiles: s.profiles }),
    ...(s.on_fail !== undefined && { onFail: s.on_fail, maxRetries: s.max_retries ?? 2 }),
    ...(s.verify !== undefined && { verify: s.verify }),
  }));

  const input = v.input
    ? { kind: v.input.kind, label: v.input.label, required: v.input.required, ...(v.input.example !== undefined && { example: v.input.example }) }
    : { kind: 'none' as const, label: '', required: false };

  return {
    name: v.name,
    label: v.label,
    ...(v.description !== undefined && { description: v.description }),
    input,
    trigger: { allow: trigger.allow, default: trigger.default, events: trigger.events as WorkflowEvent[] },
    target: { many: v.target?.many ?? false },
    run: { each: run.each, whenWaiting: run.when_waiting, maxParallel: run.max_parallel },
    steps,
  };
}

/** Reads one workflow definition from TOML. Throws an Error whose message names each wrong step and field. */
export function parseWorkflowToml(raw: string): Workflow {
  const parsed = parse(raw);
  const result = workflowTomlSchema.safeParse(parsed);
  if (!result.success) {
    throw new Error(formatIssues(result.error.issues, parsed));
  }
  return toWorkflow(result.data);
}
