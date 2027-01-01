// smol-toml is ESM-only; static import fails tsc under Node16/CJS resolution.
// eslint-disable-next-line @typescript-eslint/no-require-imports
const { parse } = require('smol-toml') as { parse: (raw: string) => Record<string, unknown> };
import { z } from 'zod';
import { MAX_BATCH_PARALLEL } from './batchRules';
import { checkStepRules, type UnreadField } from './stepRules';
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
  when: z.record(z.string(), z.string()).refine((when) => Object.keys(when).length > 0, 'must name at least one step').optional(),
} satisfies z.ZodRawShape;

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
  standalone: z.boolean().default(true),
  input: inputSchema.optional(),
  trigger: triggerSchema.optional(),
  target: targetSchema.optional(),
  run: runSchema.optional(),
  steps: z.array(z.unknown()).min(1).max(STEPS_MAX),
}).strict();

type WorkflowToml = Omit<z.infer<typeof baseWorkflowTomlSchema>, 'steps'> & { steps: WorkflowStepToml[] };
type TriggerToml = z.infer<typeof triggerSchema>;
type ScheduleToml = z.infer<typeof runSchema>;

interface Issue {
  path: PropertyKey[];
  message: string;
}

type AddIssue = (issue: Issue) => void;

const DEFAULT_TRIGGER: TriggerToml = { allow: ['now'], default: 'now', events: [] };

function knownEventInput(event: string): WorkflowInputKind | undefined {
  return Object.prototype.hasOwnProperty.call(WORKFLOW_EVENTS, event) ? WORKFLOW_EVENTS[event as WorkflowEvent] : undefined;
}

function checkTrigger(trigger: TriggerToml, inputKind: WorkflowInputKind, addIssue: AddIssue): void {
  if (!trigger.allow.includes(trigger.default)) {
    addIssue({
      message: `"${trigger.default}" must be one of allow (${trigger.allow.join(', ')})`,
      path: ['trigger', 'default'],
    });
  }
  trigger.allow.forEach((kind, j) => {
    if (trigger.allow.indexOf(kind) !== j) {
      addIssue({ message: `duplicate trigger "${kind}" in allow`, path: ['trigger', 'allow', j] });
    }
  });
  if (trigger.allow.includes('event') && trigger.events.length === 0) {
    addIssue({ message: 'allow includes "event", so events must name at least one event', path: ['trigger', 'events'] });
  }
  if (trigger.events.length > 0 && !trigger.allow.includes('event')) {
    addIssue({ message: 'events can be used only when allow includes "event"', path: ['trigger', 'events'] });
  }
  trigger.events.forEach((event, j) => {
    if (trigger.events.indexOf(event) !== j) {
      addIssue({ message: `duplicate event "${event}"`, path: ['trigger', 'events', j] });
    }
    const needed = knownEventInput(event);
    if (needed === undefined) {
      addIssue({ message: `unknown event "${event}"`, path: ['trigger', 'events', j] });
      return;
    }
    if (needed !== inputKind) {
      addIssue({
        message: `event "${event}" needs input.kind = "${needed}" (input.kind is "${inputKind}")`,
        path: ['trigger', 'events', j],
      });
    }
  });
}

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

/** Each field on its own: a wrong one is left out, so that the rules between steps still see the rest. */
function readFields(shape: z.ZodRawShape, raw: Record<string, unknown>): Record<string, unknown> {
  return Object.fromEntries(Object.entries(shape).flatMap(([field, schema]) => {
    const read = z.safeParse(schema, raw[field]);
    return read.success && read.data !== undefined ? [[field, read.data]] : [];
  }));
}

interface ReadStep {
  step: WorkflowStepToml;
  unread: Set<UnreadField>;
}

/** Reports what is wrong with one step, and returns as much of it as can be read. */
function readStep(rawStep: unknown, index: number, addIssue: AddIssue): ReadStep {
  const record = isRecord(rawStep) ? rawStep : {};
  const common = z.object(commonStepShape).passthrough().safeParse(rawStep);
  if (!common.success) {
    for (const issue of common.error.issues) addIssue({ path: ['steps', index, ...issue.path], message: issue.message });
  }
  const unreadKind = record.kind !== undefined && typeof record.kind !== 'string';
  const kind = typeof record.kind === 'string' ? record.kind : DEFAULT_WORKFLOW_STEP_KIND;
  const rule = stepKindRule(kind)!;
  // Which fields a step may have follows from its kind.
  if (isRecord(rawStep) && !unreadKind) {
    const allowed = new Set([...Object.keys(commonStepShape), ...Object.keys(rule.tomlFields)]);
    for (const field of Object.keys(record)) {
      if (!allowed.has(field)) addIssue({ path: ['steps', index, field], message: `field is not allowed for kind "${kind}"` });
    }
    const missingRequired = rule.requiredToml.filter((field) => record[field] === undefined);
    for (const field of missingRequired) addIssue({ path: ['steps', index, field], message: `required for kind "${kind}"` });
    const kindResult = z.object(rule.tomlFields).passthrough().safeParse(record);
    if (!kindResult.success) {
      for (const issue of kindResult.error.issues) {
        if (issue.path.length === 1 && missingRequired.includes(String(issue.path[0]))) continue;
        addIssue({ path: ['steps', index, ...issue.path], message: issue.message });
      }
    }
  }
  const read: Record<string, unknown> = { ...readFields(commonStepShape, record), ...readFields(rule.tomlFields, record) };
  const unread = new Set<UnreadField>(unreadKind ? ['kind'] : []);
  for (const field of ['after', 'when'] as const) {
    if (record[field] !== undefined && read[field] === undefined) unread.add(field);
  }
  // Without the step it goes back to, `max_retries` cannot be judged.
  if (record.on_fail !== undefined && read.on_fail === undefined) delete read.max_retries;
  const step = {
    // An id that is wrong still names the step for the others; a step without one keeps its place under a name of its own.
    id: typeof record.id === 'string' ? record.id : `?${index}`,
    // A `confirm` that cannot be read may have been meant as true.
    confirm: true,
    ...read,
    kind,
  } as WorkflowStepToml;
  return { step, unread };
}

/** An unknown kind stops at once: nothing else about its step can be checked. */
function assertKnownKinds(rawSteps: readonly unknown[], rawWorkflow: unknown): void {
  rawSteps.forEach((rawStep, index) => {
    if (isRecord(rawStep) && typeof rawStep.kind === 'string' && !isWorkflowStepKind(rawStep.kind)) {
      throw new Error(formatIssues([{
        path: ['steps', index, 'kind'],
        message: `unknown kind "${rawStep.kind}" (available: ${Object.keys(STEP_KIND_RULES).join(', ')})`,
      }], rawWorkflow));
    }
  });
}

/** The steps as far as they can be read; what is wrong with each and between them goes to `addIssue`. */
function readSteps(rawSteps: readonly unknown[], addIssue: AddIssue): WorkflowStepToml[] {
  const read = rawSteps.map((rawStep, index) => readStep(rawStep, index, addIssue));
  // More steps than allowed are refused anyway, and comparing them with each other takes long.
  if (rawSteps.length <= STEPS_MAX) {
    // One file does not hold the workflow a `threads` step runs: what follows the step is held to it by the loader.
    const inputs = read.map(({ step, unread }) => {
      const input = stepKindRule(step.kind)!.ruleInput(step, 'definition');
      return { ...input, ...(input.runsThreads && { childConfirms: true }), unread };
    });
    for (const issue of checkStepRules(inputs, 'definition')) addIssue(issue);
  }
  return read.map(({ step }) => step);
}

function readTrigger(raw: Record<string, unknown>, addIssue: AddIssue): void {
  const trigger = triggerSchema.optional().safeParse(raw.trigger);
  const input = inputSchema.optional().safeParse(raw.input);
  if (trigger.success && input.success) checkTrigger(trigger.data ?? DEFAULT_TRIGGER, input.data?.kind ?? 'none', addIssue);
}

/** `target.many` and the one `threads` step go together. */
function checkThreads({ target, run }: z.infer<typeof baseWorkflowTomlSchema>, steps: readonly WorkflowStepToml[], addIssue: AddIssue): void {
  const found = steps.flatMap((step, i) => (step.kind === 'threads' ? [i] : []));
  const many = target?.many ?? false;
  for (const i of found.slice(1)) addIssue({ path: ['steps', i, 'kind'], message: 'a workflow has one threads step at most' });
  if (found.length > 0 && !many) addIssue({ path: ['steps', found[0], 'kind'], message: 'a threads step needs target.many = true' });
  if (found.length === 0 && many) addIssue({ path: ['target', 'many'], message: 'many = true needs a step of kind "threads" (remove the line "many = true" to use this workflow)' });
  if (many && run !== undefined && run.max_parallel > MAX_BATCH_PARALLEL) {
    addIssue({ path: ['run', 'max_parallel'], message: `${MAX_BATCH_PARALLEL} at most with many = true` });
  }
}

function toWorkflow(v: WorkflowToml): Workflow {
  const trigger: TriggerToml = v.trigger ?? DEFAULT_TRIGGER;
  const run: ScheduleToml = v.run ?? { each: 'subthread', when_waiting: 'start_next', max_parallel: 3 };

  const steps: WorkflowStep[] = v.steps.map((step, index) => stepKindRule(step.kind)!.normalizeToml(step, index, v.steps));

  const input = v.input
    ? { kind: v.input.kind, label: v.input.label, required: v.input.required, ...(v.input.example !== undefined && { example: v.input.example }) }
    : { kind: 'none' as const, label: '', required: false };

  return {
    name: v.name,
    label: v.label,
    ...(v.description !== undefined && { description: v.description }),
    standalone: v.standalone,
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
  const rawSteps = Array.isArray(parsed.steps) ? parsed.steps : [];
  assertKnownKinds(rawSteps, parsed);

  const issues: Issue[] = [];
  const addIssue: AddIssue = (issue) => issues.push(issue);
  const root = baseWorkflowTomlSchema.safeParse(parsed);
  if (!root.success) issues.push(...root.error.issues);
  const steps = readSteps(rawSteps, addIssue);
  if (root.success) checkThreads(root.data, steps, addIssue);
  readTrigger(parsed, addIssue);

  if (!root.success || issues.length > 0) throw new Error(formatIssues(issues, parsed));
  return toWorkflow({ ...root.data, steps });
}
