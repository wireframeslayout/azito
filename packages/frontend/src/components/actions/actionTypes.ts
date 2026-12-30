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

/** The one place a title is made from what the hub says of an item. */
export function itemTitle({ title, titleKey }: Pick<WaitingItem, 'title' | 'titleKey'>): string {
  return titleKey === 'step' ? i18n.t('workspace:actions.stepTitle', { name: title }) : title;
}

/** The same answer whatever order its keys were written in. */
export function sameAnswer(a: unknown, b: unknown): boolean {
  if (typeof a !== 'object' || a === null || typeof b !== 'object' || b === null) return a === b;
  const left = a as Record<string, unknown>;
  const right = b as Record<string, unknown>;
  const keys = Object.keys(left);
  return keys.length === Object.keys(right).length && keys.every((key) => sameAnswer(left[key], right[key]));
}

/** The one place the name of a choice is worded. */
export function choiceLabel({ label }: Pick<Choice, 'label'>): string {
  return label;
}

export type DetailRead = RouteResponse<'GET /api/waiting-items/:source/:itemId'>;
/** An answer of any source, as it is being written. */
export type Answer = Record<string, unknown>;
