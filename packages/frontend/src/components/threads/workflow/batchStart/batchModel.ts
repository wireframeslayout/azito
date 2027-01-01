import type { BatchCandidate, WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';

export type PreviousChoice = NonNullable<NonNullable<WorkflowRunRequest['items']>[number]['previous']>;
export type PreviousItem = NonNullable<WorkflowRunPreview['batch']>['previous'][number];

export const MAX_ITEMS = 50;
export const REQUEST_MAX = 100_000;

export interface DraftItem {
  threadId: number;
  /** What the person wrote; null while the sub-thread's own text stands. */
  request: string | null;
  after: number[];
  previous?: PreviousChoice;
  /** The texts the request came from, as the person last saw them; `previous` null while none of a batch before was. */
  seen?: { description: string; previous: string | null };
}

export interface BatchSelection {
  items: DraftItem[];
  /**
   * What the person has taken out, with what was written and chosen for it, which choosing it again brings back. Those of
   * the batch before are not taken in again by themselves.
   */
  left: DraftItem[];
  maxParallel: number | null;
}

export const EMPTY_SELECTION: BatchSelection = { items: [], left: [], maxParallel: null };

const itemOf = (items: readonly DraftItem[], id: number) => items.find((item) => item.threadId === id);

/** Whether `from` waits for `to`, also by way of others. */
export function waitsFor(items: readonly DraftItem[], from: number, to: number, seen = new Set<number>()): boolean {
  if (seen.has(from)) return false;
  seen.add(from);
  return (itemOf(items, from)?.after ?? []).some((id) => id === to || waitsFor(items, id, to, seen));
}

/** Whether `item` waiting for `other` would leave them waiting for each other. */
export function wouldCycle(items: readonly DraftItem[], item: number, other: number): boolean {
  return item === other || waitsFor(items, other, item);
}

export function select(selection: BatchSelection, threadId: number): BatchSelection {
  if (itemOf(selection.items, threadId) || selection.items.length >= MAX_ITEMS) return selection;
  const held = itemOf(selection.left, threadId) ?? { threadId, request: null, after: [] };
  const items = [...selection.items, { ...held, after: [] as number[] }].sort((a, b) => a.threadId - b.threadId);
  const next = { ...selection, items, left: selection.left.filter((item) => item.threadId !== threadId) };
  // What it waited for, as far as that is still chosen and makes no circle with what was chosen since.
  return held.after.reduce((made, id) => waitFor(made, threadId, id), next);
}

/** `threadId` waiting for `other`, where both are chosen and they would not wait for each other. */
function waitFor(selection: BatchSelection, threadId: number, other: number): BatchSelection {
  const waiting = itemOf(selection.items, threadId);
  if (!waiting || !itemOf(selection.items, other) || wouldCycle(selection.items, threadId, other)) return selection;
  return change(selection, threadId, { after: [...waiting.after, other] });
}

/** Takes one out, and with it the others' waiting for it. `unlinked`: those that waited. */
export function leaveOut(selection: BatchSelection, threadId: number): { selection: BatchSelection; unlinked: number[] } {
  const unlinked = selection.items.filter((item) => item.after.includes(threadId)).map((item) => item.threadId);
  const taken = itemOf(selection.items, threadId);
  return {
    unlinked,
    selection: {
      ...selection,
      items: selection.items.filter((item) => item.threadId !== threadId)
        .map((item) => ({ ...item, after: item.after.filter((id) => id !== threadId) })),
      left: taken ? [...selection.left.filter((item) => item.threadId !== threadId), taken] : selection.left,
    },
  };
}

export function change(selection: BatchSelection, threadId: number, patch: Partial<Omit<DraftItem, 'threadId'>>): BatchSelection {
  return { ...selection, items: selection.items.map((item) => (item.threadId === threadId ? { ...item, ...patch } : item)) };
}

/**
 * Takes in the sub-threads of the batch before that are still there and were not left out, with what they waited for as far
 * as that makes no circle with what is chosen. The same selection when there is nothing to take in.
 */
export function takePrevious(selection: BatchSelection, previous: readonly PreviousItem[], known: ReadonlySet<number>): BatchSelection {
  const fresh = previous.filter((item) => (
    known.has(item.threadId) && !itemOf(selection.left, item.threadId) && !itemOf(selection.items, item.threadId)
  ));
  if (fresh.length === 0) return selection;
  let next = fresh.reduce((made, item) => select(made, item.threadId), selection);
  for (const { threadId, after } of fresh) next = after.reduce((made, id) => waitFor(made, threadId, id), next);
  return next;
}

/** What is sent for each: its own request where written, else that of the batch before, else the sub-thread's text. */
export function requestOf(
  item: DraftItem, previous: readonly PreviousItem[], candidates: readonly BatchCandidate[],
): string {
  return item.request
    ?? previous.find((each) => each.threadId === item.threadId)?.request
    ?? candidates.find((each) => each.threadId === item.threadId)?.description
    ?? '';
}

type Text = NonNullable<DraftItem['seen']>;

/** The texts an unwritten request comes from, as they are now. */
export function textsOf(threadId: number, previous: readonly PreviousItem[], candidates: readonly BatchCandidate[]): Text {
  return {
    description: candidates.find((each) => each.threadId === threadId)?.description ?? '',
    previous: previous.find((each) => each.threadId === threadId)?.request ?? null,
  };
}

/**
 * Whether the request that would be sent is no longer the one that was seen, by a change made elsewhere: not by what the
 * person wrote (theirs stands), and not by choosing to go on, which brings the request of the batch before.
 */
export function isTextUnseen({ request, seen }: DraftItem, now: Text): boolean {
  if (request !== null || !seen) return false;
  if (now.previous !== null) return seen.previous !== null && now.previous !== seen.previous;
  return now.description !== seen.description;
}

/** What to keep as seen of an item that has not been looked at for it yet, or undefined where nothing is new. */
export function firstSeen({ seen }: DraftItem, now: Text): Text | undefined {
  if (!seen) return now;
  return seen.previous === null && now.previous !== null ? { ...seen, previous: now.previous } : undefined;
}

/** The order they can go in: those of one group may go at the same time, after the groups before. */
export function orderOf(items: readonly DraftItem[]): number[][] {
  const depth = new Map<number, number>();
  const depthOf = (id: number): number => {
    const known = depth.get(id);
    if (known !== undefined) return known;
    depth.set(id, 0);
    const found = 1 + Math.max(-1, ...(itemOf(items, id)?.after ?? []).map(depthOf));
    depth.set(id, found);
    return found;
  };
  const groups: number[][] = [];
  for (const { threadId } of items) (groups[depthOf(threadId)] ??= []).push(threadId);
  return groups.filter(Boolean);
}
