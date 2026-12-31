import type { RouteResponse } from '@azito/contract';
import i18n from '../../i18n';

export type WaitingList = RouteResponse<'GET /api/waiting-items'>;
export type WaitingItem = WaitingList['items'][number];
export type HeldAnswer = WaitingList['held'][number];
export type Choice = WaitingItem['choices'][number];

/** A list as it was read, with when: `remainingMs` of the held answers counts from then. */
export type WaitingRead = WaitingList & { receivedAt: number };

/** A held answer with the moment (`performance.now()`) it is sent. */
export type Held = HeldAnswer & { deadline: number };

export function itemKey({ source, itemId }: { source: string; itemId: string }): string {
  return `${source}:${itemId}`;
}

export function withDeadline(held: HeldAnswer, receivedAt: number): Held {
  return { ...held, deadline: receivedAt + held.remainingMs };
}

export const CHOICE_PATHS: Record<NonNullable<Choice['labelKey']>, string> = {
  apply: 'workspace:actions.choice.apply',
  reject: 'workspace:actions.choice.reject',
  done: 'workspace:actions.choice.done',
  retry: 'workspace:actions.choice.retry',
  skip: 'workspace:actions.choice.skip',
  skip_dependents: 'workspace:actions.choice.skipDependents',
  skip_unlink: 'workspace:actions.choice.skipUnlink',
  stop_batch: 'workspace:actions.choice.stopBatch',
  remerge: 'workspace:actions.choice.remerge',
  start: 'workspace:actions.choice.start',
  decline: 'workspace:actions.choice.decline',
};

/** `named` words the title with the name the hub gave, `bare` is for one without a name. */
export const TITLE_PATHS: Record<NonNullable<WaitingItem['titleKey']>, { named: string; bare: string }> = {
  step: { named: 'workspace:actions.stepTitle', bare: 'workspace:actions.stepTitle' },
  plan: { named: 'workspace:actions.planTitle', bare: 'workspace:actions.planTitleBare' },
  execution: { named: 'workspace:actions.executionTitle', bare: 'workspace:actions.executionTitleBare' },
};

export const PHASE_PATHS: Record<string, string> = {
  planning: 'workspace:actions.phase.planning',
  implementing: 'workspace:actions.phase.implementing',
  reviewing: 'workspace:actions.phase.reviewing',
  testing: 'workspace:actions.phase.testing',
  pushing: 'workspace:actions.phase.pushing',
};

/** A table's own entry: a key of a newer hub, or a name that only an object has, is none. */
function entry<T>(table: Record<string, T>, key: string | undefined): T | undefined {
  return key !== undefined && Object.prototype.hasOwnProperty.call(table, key) ? table[key] : undefined;
}

/** The one place a title is made from what the hub says of an item. */
export function itemTitle({ title, titleKey }: Pick<WaitingItem, 'title' | 'titleKey'>): string {
  const paths = entry(TITLE_PATHS, titleKey);
  if (!paths) return title;
  // Only the phase of a plan is a name of ours: a step's and a task's are kept as they were written.
  const phase = titleKey === 'plan' ? entry(PHASE_PATHS, title) : undefined;
  return i18n.t(title === '' ? paths.bare : paths.named, { name: phase ? i18n.t(phase) : title });
}

/** The one place the name of a choice is made. */
export function choiceLabel({ label, labelKey }: Pick<Choice, 'label' | 'labelKey'>): string {
  const path = entry(CHOICE_PATHS, labelKey);
  return path ? i18n.t(path) : label;
}

/** The same answer whatever order its keys were written in. */
export function sameAnswer(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return a === b;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => sameAnswer(left[key], right[key]));
}

export type DetailRead = RouteResponse<'GET /api/waiting-items/:source/:itemId'>;
/** An answer of any source, as it is being written. */
export type Answer = Record<string, unknown>;
