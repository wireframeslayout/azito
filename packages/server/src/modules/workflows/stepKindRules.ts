import { z } from 'zod';
import { WORKFLOW_CONVERSATIONS, WORKFLOW_VERIFY_KINDS, type AgentWorkflowStep, type WorkflowConversation, type WorkflowStep } from './Workflow';
import type { StepRuleForm, StepRuleInput } from './stepRules';
import type { SnapshotStep } from './snapshot/RunSnapshotContent';

export interface WorkflowStepToml extends Record<string, unknown> {
  id: string;
  label?: string;
  kind?: string;
  after?: string[];
  confirm: boolean;
}

export interface StepKindRule {
  tomlFields: z.ZodRawShape;
  requiredToml: readonly string[];
  snapshotFields: z.ZodRawShape;
  skillField: string | null;
  profileField: string | null;
  omitKindWhenDefault: boolean;
  normalizeToml(step: WorkflowStepToml, index: number, all: readonly WorkflowStepToml[]): WorkflowStep;
  toSnapshot(step: WorkflowStep, defaultProfile: string): SnapshotStep;
  profileNames(step: WorkflowStep, defaultProfile: string): string[];
  conversation(step: object): WorkflowConversation | undefined;
  ruleInput(step: object, form: StepRuleForm): StepRuleInput;
}

function partnersOf(step: AgentWorkflowStep, defaultProfile: string): string[] {
  const named = step.profiles === undefined ? [defaultProfile] : [...step.profiles];
  return step.count === undefined || step.count === 1 ? named : Array<string>(step.count).fill(named[0]);
}

const agentRule: StepKindRule = {
  tomlFields: {
    skill: z.string().min(1),
    writes: z.boolean().default(false),
    conversation: z.enum(WORKFLOW_CONVERSATIONS).default('run'),
    count: z.number().int().min(1).max(5).optional(),
    profiles: z.array(z.string().regex(/^[a-z0-9][a-z0-9-]*$/)).min(1).max(5).optional(),
    on_fail: z.string().optional(),
    max_retries: z.number().int().min(1).max(5).optional(),
    verify: z.enum(WORKFLOW_VERIFY_KINDS).optional(),
  },
  requiredToml: ['skill'],
  snapshotFields: {
    skill: z.string().min(1),
    writes: z.boolean(),
    conversation: z.enum(WORKFLOW_CONVERSATIONS),
    profiles: z.array(z.string().min(1)).min(1),
    onFail: z.string().optional(),
    maxRetries: z.number().int().min(1).max(5).optional(),
    verify: z.enum(WORKFLOW_VERIFY_KINDS).optional(),
  },
  skillField: 'skill',
  profileField: 'profiles',
  omitKindWhenDefault: true,
  normalizeToml(step, index, all) {
    const onFail = step.on_fail as string | undefined;
    return {
      id: step.id,
      label: step.label ?? step.id,
      kind: 'agent',
      skill: step.skill as string,
      after: step.after ?? (index === 0 ? [] : [all[index - 1].id]),
      confirm: step.confirm,
      writes: (step.writes as boolean | undefined) ?? false,
      conversation: (step.conversation as WorkflowConversation | undefined) ?? 'run',
      ...(step.count !== undefined && { count: step.count as number }),
      ...(step.profiles !== undefined && { profiles: step.profiles as string[] }),
      ...(onFail !== undefined && { onFail, maxRetries: (step.max_retries as number | undefined) ?? 2 }),
      ...(step.verify !== undefined && { verify: step.verify as AgentWorkflowStep['verify'] }),
    };
  },
  toSnapshot(step, defaultProfile) {
    const agent = step as AgentWorkflowStep;
    return {
      id: agent.id,
      label: agent.label,
      skill: agent.skill,
      after: [...agent.after],
      confirm: agent.confirm,
      writes: agent.writes,
      conversation: agent.conversation,
      profiles: partnersOf(agent, defaultProfile),
      ...(agent.onFail !== undefined && { onFail: agent.onFail }),
      ...(agent.maxRetries !== undefined && { maxRetries: agent.maxRetries }),
      ...(agent.verify !== undefined && { verify: agent.verify }),
    };
  },
  profileNames(step, defaultProfile) {
    return partnersOf(step as AgentWorkflowStep, defaultProfile);
  },
  conversation(step) {
    return (step as AgentWorkflowStep).conversation;
  },
  ruleInput(step, form) {
    const agent = step as AgentWorkflowStep & WorkflowStepToml;
    return {
      id: agent.id,
      after: agent.after,
      confirm: agent.confirm,
      writes: agent.writes,
      conversation: agent.conversation,
      count: agent.count,
      profiles: agent.profiles,
      onFail: form === 'definition' ? agent.on_fail as string | undefined : agent.onFail,
      maxRetries: form === 'definition' ? agent.max_retries as number | undefined : agent.maxRetries,
    };
  },
};

export const STEP_KIND_RULES = { agent: agentRule } as const;

export type WorkflowStepKind = keyof typeof STEP_KIND_RULES;

export const DEFAULT_WORKFLOW_STEP_KIND: WorkflowStepKind = 'agent';

export function isWorkflowStepKind(value: string): value is WorkflowStepKind {
  return Object.prototype.hasOwnProperty.call(STEP_KIND_RULES, value);
}

export function stepKindRule(kind: string | undefined): StepKindRule | undefined {
  const resolved = kind ?? DEFAULT_WORKFLOW_STEP_KIND;
  return isWorkflowStepKind(resolved) ? STEP_KIND_RULES[resolved] : undefined;
}
