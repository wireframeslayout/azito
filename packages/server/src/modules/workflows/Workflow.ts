// A workflow definition (packages/server/src/modules/workflows): what a request goes through, in which order, and what
// the steps need from each other. This file holds the normalized shape the loader and the API answer with.

export const WORKFLOW_INPUT_KINDS = ['request', 'pr', 'file', 'period', 'none'] as const;
export type WorkflowInputKind = (typeof WORKFLOW_INPUT_KINDS)[number];

export const WORKFLOW_TRIGGER_KINDS = ['now', 'schedule', 'event'] as const;
export type WorkflowTriggerKind = (typeof WORKFLOW_TRIGGER_KINDS)[number];

/** The known events and the kind of input each one carries. One table: the schema and the tests read it from here. */
export const WORKFLOW_EVENTS = {
  'issue.labeled': 'request',
  'pr.merged': 'pr',
  'file.added': 'file',
} as const;
export type WorkflowEvent = keyof typeof WORKFLOW_EVENTS;

export const WORKFLOW_VERIFY_KINDS = ['push'] as const;
export type WorkflowVerifyKind = (typeof WORKFLOW_VERIFY_KINDS)[number];

export const WORKFLOW_RUN_EACH = ['subthread', 'same_thread'] as const;
export type WorkflowRunEach = (typeof WORKFLOW_RUN_EACH)[number];

export const WORKFLOW_WHEN_WAITING = ['start_next', 'skip'] as const;
export type WorkflowWhenWaiting = (typeof WORKFLOW_WHEN_WAITING)[number];

export const WORKFLOW_CONVERSATIONS = ['run', 'new'] as const;
export type WorkflowConversation = (typeof WORKFLOW_CONVERSATIONS)[number];

export type WorkflowLayer = 'builtin' | 'global' | 'project';

export interface WorkflowInput {
  kind: WorkflowInputKind;
  label: string;
  required: boolean;
  example?: string;
}

export interface WorkflowTrigger {
  allow: WorkflowTriggerKind[];
  default: WorkflowTriggerKind;
  events: WorkflowEvent[];
}

export interface WorkflowTarget {
  many: boolean;
}

export interface WorkflowRun {
  each: WorkflowRunEach;
  whenWaiting: WorkflowWhenWaiting;
  maxParallel: number;
}

export interface WorkflowStepBase {
  id: string;
  label: string;
  /** The steps this one waits for. Always an array: empty is the start of the workflow. */
  after: string[];
  confirm: boolean;
  /** The step runs only when each named `evaluate` step of `after` gave this answer. */
  when?: Record<string, string>;
  profiles?: string[];
  onFail?: string;
  /** Present only with `onFail`. */
  maxRetries?: number;
}

export interface AgentWorkflowStep extends WorkflowStepBase {
  kind: 'agent';
  skill: string;
  writes: boolean;
  conversation: WorkflowConversation;
  /** How many times the step's one profile is asked at once; absent means once per profile. */
  count?: number;
  verify?: WorkflowVerifyKind;
}

/** An AI picks one of `choices`; the answer decides which steps run. It writes nothing. */
export interface EvaluateWorkflowStep extends WorkflowStepBase {
  kind: 'evaluate';
  question: string;
  choices: string[];
}

/**
 * Runs `workflow` once for each sub-thread of the run's thread and merges what they did into the run's branch. It edits
 * no file itself: the runs it starts do.
 */
export interface ThreadsWorkflowStep extends WorkflowStepBase {
  kind: 'threads';
  workflow: string;
  writes: true;
}

export type WorkflowStep = AgentWorkflowStep | EvaluateWorkflowStep | ThreadsWorkflowStep;

export interface Workflow {
  name: string;
  label: string;
  description?: string;
  /** False: run by another workflow only, never started by itself. */
  standalone: boolean;
  input: WorkflowInput;
  trigger: WorkflowTrigger;
  target: WorkflowTarget;
  run: WorkflowRun;
  steps: WorkflowStep[];
}
