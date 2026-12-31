import { z } from 'zod';
import {
  WORKFLOW_CONVERSATIONS,
  WORKFLOW_VERIFY_KINDS,
  type AgentWorkflowStep,
  type EvaluateWorkflowStep,
  type ThreadsWorkflowStep,
  type WorkflowConversation,
  type WorkflowStep,
} from './Workflow';
import type { StepRuleForm, StepRuleInput } from './stepRules';
import type { SnapshotAgentStep, SnapshotEvaluateStep, SnapshotStep, SnapshotThreadsStep } from './snapshot/RunSnapshotContent';

const NAME_PATTERN = /^[a-z0-9][a-z0-9-]*$/;
const QUESTION_MAX_CHARS = 1000;
/** An evaluation has no skill folder to name. */
const SIDEKICK_VARIABLE = /\{\{sidekick\.\w+\}\}/;

export interface WorkflowStepToml extends Record<string, unknown> {
  id: string;
  label?: string;
  kind?: string;
  after?: string[];
  confirm: boolean;
  when?: Record<string, string>;
}

/** `W` and `S` are the kind's step in a definition and in a run snapshot. */
export interface StepKindRule<W extends WorkflowStep = WorkflowStep, S extends SnapshotStep = SnapshotStep> {
  tomlFields: z.ZodRawShape;
  requiredToml: readonly string[];
  snapshotFields: z.ZodRawShape;
  normalizeToml(step: WorkflowStepToml, index: number, all: readonly WorkflowStepToml[]): W;
  toSnapshot(step: W, defaultProfile: string): S;
  /** The skill the step needs from the skill packages, or null. */
  skillName(step: W | S): string | null;
  /** Text of the step itself that is expanded like a skill body, or null. */
  ownText(step: W | S): string | null;
  snapshotProfiles(step: S): string[];
  profileNames(step: W, defaultProfile: string): string[];
  conversation(step: W | S): WorkflowConversation;
  ruleInput(step: object, form: StepRuleForm): StepRuleInput;
}

function partnersOf(step: AgentWorkflowStep, defaultProfile: string): string[] {
  const named = step.profiles === undefined ? [defaultProfile] : [...step.profiles];
  return step.count === undefined || step.count === 1 ? named : Array<string>(step.count).fill(named[0]);
}

function profileList(max: number) {
  return z.array(z.string().regex(NAME_PATTERN)).min(1).max(max).optional();
}

const failureTomlFields = {
  on_fail: z.string().optional(),
  max_retries: z.number().int().min(1).max(5).optional(),
} satisfies z.ZodRawShape;

const failureSnapshotFields = {
  onFail: z.string().optional(),
  maxRetries: z.number().int().min(1).max(5).optional(),
} satisfies z.ZodRawShape;

/** The fields every kind reads from TOML in the same way. */
function commonFields(step: WorkflowStepToml, index: number, all: readonly WorkflowStepToml[]) {
  const onFail = step.on_fail as string | undefined;
  return {
    id: step.id,
    label: step.label ?? step.id,
    after: step.after ?? (index === 0 ? [] : [all[index - 1].id]),
    confirm: step.confirm,
    ...(step.when !== undefined && { when: step.when }),
    ...(step.profiles !== undefined && { profiles: step.profiles as string[] }),
    ...(onFail !== undefined && { onFail, maxRetries: (step.max_retries as number | undefined) ?? 2 }),
  };
}

function commonSnapshot(step: WorkflowStep) {
  return {
    id: step.id,
    label: step.label,
    after: [...step.after],
    confirm: step.confirm,
    ...(step.when !== undefined && { when: { ...step.when } }),
    ...(step.onFail !== undefined && { onFail: step.onFail }),
    ...(step.maxRetries !== undefined && { maxRetries: step.maxRetries }),
  };
}

/** What the rules read of a step of any kind. */
function commonRuleInput(step: object, form: StepRuleForm): StepRuleInput {
  const raw = step as WorkflowStepToml & WorkflowStep;
  return {
    id: raw.id,
    kind: raw.kind,
    after: raw.after,
    confirm: raw.confirm,
    when: raw.when,
    profiles: raw.profiles,
    onFail: form === 'definition' ? raw.on_fail as string | undefined : raw.onFail,
    maxRetries: form === 'definition' ? raw.max_retries as number | undefined : raw.maxRetries,
  };
}

const agentRule: StepKindRule<AgentWorkflowStep, SnapshotAgentStep> = {
  tomlFields: {
    skill: z.string().min(1),
    writes: z.boolean().default(false),
    conversation: z.enum(WORKFLOW_CONVERSATIONS).default('run'),
    count: z.number().int().min(1).max(5).optional(),
    profiles: profileList(5),
    ...failureTomlFields,
    verify: z.enum(WORKFLOW_VERIFY_KINDS).optional(),
  },
  requiredToml: ['skill'],
  snapshotFields: {
    skill: z.string().min(1),
    writes: z.boolean(),
    conversation: z.enum(WORKFLOW_CONVERSATIONS),
    profiles: z.array(z.string().min(1)).min(1),
    ...failureSnapshotFields,
    verify: z.enum(WORKFLOW_VERIFY_KINDS).optional(),
  },
  normalizeToml(step, index, all) {
    return {
      ...commonFields(step, index, all),
      kind: 'agent',
      skill: step.skill as string,
      writes: (step.writes as boolean | undefined) ?? false,
      conversation: (step.conversation as WorkflowConversation | undefined) ?? 'run',
      ...(step.count !== undefined && { count: step.count as number }),
      ...(step.verify !== undefined && { verify: step.verify as AgentWorkflowStep['verify'] }),
    };
  },
  toSnapshot(step, defaultProfile) {
    return {
      ...commonSnapshot(step),
      skill: step.skill,
      writes: step.writes,
      conversation: step.conversation,
      profiles: partnersOf(step, defaultProfile),
      ...(step.verify !== undefined && { verify: step.verify }),
    };
  },
  skillName: (step) => step.skill,
  ownText: () => null,
  snapshotProfiles: (step) => step.profiles,
  profileNames: partnersOf,
  conversation: (step) => step.conversation,
  ruleInput(step, form) {
    const agent = step as AgentWorkflowStep;
    return { ...commonRuleInput(step, form), writes: agent.writes, conversation: agent.conversation, count: agent.count };
  },
};

const evaluateRule: StepKindRule<EvaluateWorkflowStep, SnapshotEvaluateStep> = {
  tomlFields: {
    question: z.string().min(1).max(QUESTION_MAX_CHARS)
      .refine((question) => !SIDEKICK_VARIABLE.test(question), 'an evaluate step has no skill folder: {{sidekick.*}} cannot be used'),
    choices: z.array(z.string().regex(NAME_PATTERN)).min(2).max(5),
    profiles: profileList(1),
    ...failureTomlFields,
  },
  requiredToml: ['question', 'choices'],
  snapshotFields: {
    question: z.string().min(1),
    choices: z.array(z.string().min(1)).min(2).max(5),
    profiles: z.array(z.string().min(1)).length(1),
    ...failureSnapshotFields,
  },
  normalizeToml(step, index, all) {
    return { ...commonFields(step, index, all), kind: 'evaluate', question: step.question as string, choices: step.choices as string[] };
  },
  toSnapshot(step, defaultProfile) {
    return {
      ...commonSnapshot(step),
      kind: 'evaluate',
      question: step.question,
      choices: [...step.choices],
      profiles: step.profiles === undefined ? [defaultProfile] : [...step.profiles],
    };
  },
  skillName: () => null,
  ownText: (step) => step.question,
  snapshotProfiles: (step) => step.profiles,
  profileNames: (step, defaultProfile) => step.profiles ?? [defaultProfile],
  conversation: () => 'new',
  ruleInput(step, form) {
    return { ...commonRuleInput(step, form), writes: false, conversation: 'new', choices: (step as EvaluateWorkflowStep).choices };
  },
};

/** The step has no partner of its own: the runs of `workflow` are asked instead. */
const threadsRule: StepKindRule<ThreadsWorkflowStep, SnapshotThreadsStep> = {
  tomlFields: {
    workflow: z.string().regex(NAME_PATTERN),
    writes: z.literal(true).optional(),
  },
  requiredToml: ['workflow'],
  snapshotFields: {
    workflow: z.string().min(1),
    writes: z.literal(true),
    profiles: z.array(z.string()).length(0),
  },
  normalizeToml(step, index, all) {
    return { ...commonFields(step, index, all), kind: 'threads', workflow: step.workflow as string, writes: true };
  },
  toSnapshot(step) {
    return { ...commonSnapshot(step), kind: 'threads', workflow: step.workflow, writes: true, profiles: [] };
  },
  skillName: () => null,
  ownText: () => null,
  snapshotProfiles: () => [],
  profileNames: () => [],
  conversation: () => 'new',
  ruleInput(step, form) {
    return { ...commonRuleInput(step, form), writes: true, conversation: 'new', runsThreads: true };
  },
};

export const STEP_KIND_RULES = { agent: agentRule, evaluate: evaluateRule, threads: threadsRule } as const;

export type WorkflowStepKind = keyof typeof STEP_KIND_RULES;

export const DEFAULT_WORKFLOW_STEP_KIND: WorkflowStepKind = 'agent';

export function isWorkflowStepKind(value: string): value is WorkflowStepKind {
  return Object.prototype.hasOwnProperty.call(STEP_KIND_RULES, value);
}

export function stepKindRule(kind: string | undefined): StepKindRule | undefined {
  const resolved = kind ?? DEFAULT_WORKFLOW_STEP_KIND;
  return isWorkflowStepKind(resolved) ? STEP_KIND_RULES[resolved] : undefined;
}
