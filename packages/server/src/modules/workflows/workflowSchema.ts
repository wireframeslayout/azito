// smol-toml is ESM-only; static import fails tsc under Node16/CJS resolution.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parse } = require('smol-toml') as { parse: (raw: string) => Record<string, unknown> };
import { z } from 'zod';
import { checkStepRules } from './stepRules';
import { DEFAULT_WORKFLOW_STEP_KIND, isWorkflowStepKind, STEP_KIND_RULES, stepKindRule, type WorkflowStepToml } from './stepKindRules';
import {
  WORKFLOW_EVENTS,
  WORKFLOW_INPUT_KINDS,
  WORKFLOW_RUN_EACH,
  WORKFLOW_TRIGGER_KINDS,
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
const commonStepShape = {
  id: z.string().regex(NAME_PATTERN),
  label: z.string().max(LABEL_MAX_CHARS).optional(),
  kind: z.string().optional(),
  after: z.array(z.string()).optional(),
  confirm: z.boolean().default(false),
} satisfies z.ZodRawShape;
const commonStepSchema = z.object(commonStepShape).passthrough();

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
  steps: z.array(z.unknown()).min(1).max(STEPS_MAX),
}).strict();

type WorkflowToml = Omit<z.infer<typeof baseWorkflowTomlSchema>, 'steps'> & { steps: WorkflowStepToml[] };
type TriggerToml = z.infer<typeof triggerSchema>;
type ScheduleToml = z.infer<typeof runSchema>;
type RefineCtx = z.core.$RefinementCtx;

function checkSteps(val: WorkflowToml, ctx: RefineCtx): void {
  const steps = val.steps.map((step) => stepKindRule(step.kind)!.ruleInput(step, 'definition'));
  for (const issue of checkStepRules(steps, 'definition')) {
    ctx.addIssue({ code: 'custom', message: issue.message, path: issue.path });
  }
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

const workflowTomlSchema = baseWorkflowTomlSchema.superRefine((rawVal, ctx) => {
  checkSteps(rawVal as WorkflowToml, ctx);
  const val = rawVal as WorkflowToml;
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

function isRecord(value: unknown): value is Record<string, unknown> {
  return typeof value === 'object' && value !== null && !Array.isArray(value);
}

function parseWorkflowSteps(rawSteps: readonly unknown[], rawWorkflow: unknown): WorkflowStepToml[] {
  for (let index = 0; index < rawSteps.length; index++) {
    const rawStep = rawSteps[index];
    if (isRecord(rawStep) && typeof rawStep.kind === 'string' && !isWorkflowStepKind(rawStep.kind)) {
      throw new Error(formatIssues([{
        path: ['steps', index, 'kind'],
        message: `unknown kind "${rawStep.kind}" (available: ${Object.keys(STEP_KIND_RULES).join(', ')})`,
      }], rawWorkflow));
    }
  }

  const issues: Array<{ path: PropertyKey[]; message: string }> = [];
  const steps: WorkflowStepToml[] = [];
  rawSteps.forEach((rawStep, index) => {
    const common = commonStepSchema.safeParse(rawStep);
    if (!common.success) {
      issues.push(...common.error.issues.map((issue) => ({ path: ['steps', index, ...issue.path], message: issue.message })));
      return;
    }

    const kind = common.data.kind ?? DEFAULT_WORKFLOW_STEP_KIND;
    const rule = stepKindRule(kind)!;
    const rawRecord = isRecord(rawStep) ? rawStep : {};
    const allowed = new Set([...Object.keys(commonStepShape), ...Object.keys(rule.tomlFields)]);
    for (const field of Object.keys(rawRecord)) {
      if (!allowed.has(field)) {
        issues.push({ path: ['steps', index, field], message: `field is not allowed for kind "${kind}"` });
      }
    }

    const missingRequired = rule.requiredToml.filter((field) => rawRecord[field] === undefined);
    for (const field of missingRequired) {
      issues.push({ path: ['steps', index, field], message: `required for kind "${kind}"` });
    }

    const kindResult = z.object(rule.tomlFields).passthrough().safeParse(rawStep);
    if (!kindResult.success) {
      issues.push(...kindResult.error.issues
        .filter((issue) => !(issue.path.length === 1 && missingRequired.includes(String(issue.path[0]))))
        .map((issue) => ({ path: ['steps', index, ...issue.path], message: issue.message })));
      return;
    }
    steps.push({ ...common.data, ...kindResult.data, kind } as WorkflowStepToml);
  });

  if (issues.length > 0) throw new Error(formatIssues(issues, rawWorkflow));
  return steps;
}

function toWorkflow(v: WorkflowToml): Workflow {
  const trigger: TriggerToml = v.trigger ?? { allow: ['now'], default: 'now', events: [] };
  const run: ScheduleToml = v.run ?? { each: 'subthread', when_waiting: 'start_next', max_parallel: 3 };

  const steps: WorkflowStep[] = v.steps.map((step, index) => stepKindRule(step.kind)!.normalizeToml(step, index, v.steps));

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
  const root = baseWorkflowTomlSchema.safeParse(parsed);
  if (!root.success) throw new Error(formatIssues(root.error.issues, parsed));

  const steps = parseWorkflowSteps(root.data.steps, parsed);
  const result = workflowTomlSchema.safeParse({ ...root.data, steps });
  if (!result.success) {
    throw new Error(formatIssues(result.error.issues, parsed));
  }
  return toWorkflow(result.data as WorkflowToml);
}
