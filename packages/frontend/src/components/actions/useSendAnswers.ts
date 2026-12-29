import { useMemo } from 'react';
import type { RouteBody } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { randomUuid } from '../../lib/uuid';
import type { ActionStore } from './actionStore';
import { itemKey, sameAnswer, type Held, type HeldAnswer } from './actionTypes';
import { isSelected } from './listModel';

/** After this a request counts as not answered: it is sent again with the same ID, which the hub takes once. */
const ANSWER_WAIT_MS = 10_000;

async function withTimeout<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), ANSWER_WAIT_MS);
  try {
    return await request(controller.signal);
  } finally {
    clearTimeout(timer);
  }
}

const refusal = (body: unknown, status: number) => {
  const { code, error } = (body ?? {}) as { code?: string; error?: string };
  return { code, reason: error ?? `HTTP ${status}` };
};

type Outcome = 'held' | 'failed' | 'unreachable';

/** Sends the chosen answer of one item to be held. */
async function hold(store: ActionStore, key: string): Promise<Outcome> {
  const { list, drafts, held } = store.getState();
  const item = list?.items.find((candidate) => itemKey(candidate) === key);
  const draft = drafts[key];
  if (!item || !draft || !isSelected(item, draft, held[key])) return 'failed';
  // Kept before it is sent: a reply that is lost does not make a second answer.
  const holdId = draft.holdId ?? randomUuid();
  store.setDraft(key, { ...draft, holdId, accepted: false, returned: false });
  store.setNote(key, null);
  const body = { id: holdId, source: item.source, itemId: item.itemId, rev: draft.rev, answer: draft.answer };
  let response;
  try {
    response = await withTimeout((signal) => callApiWithStatus(
      'POST /api/held-answers',
      { body: body as unknown as RouteBody<'POST /api/held-answers'> },
      { signal },
    ));
  } catch {
    store.setNote(key, { kind: 'unreachable' });
    return 'unreachable';
  }
  const current = store.getState().drafts[key];
  if (response.status === 200 || response.status === 201) {
    const answer = response.body as HeldAnswer;
    // The ID was used and taken back: the next send takes a new one.
    if (answer.state === 'cancelled' || answer.state === 'closed') {
      if (current) store.setDraft(key, { ...current, holdId: null, accepted: false });
      store.setNote(key, { kind: 'unreachable' });
      return 'failed';
    }
    if (answer.state === 'sent') {
      // Given already (a reply that was lost): nothing of it is left to keep.
      store.setDraft(key, null);
      store.reread();
    } else {
      if (current) store.setDraft(key, { ...current, accepted: true });
      store.setHeld(key, answer);
    }
    // The ID was used before, and that answer has come back since: nothing is being sent.
    return answer.state === 'returned' ? 'failed' : 'held';
  }
  const { code, reason } = refusal(response.body, response.status);
  if (code === 'changed') store.setNote(key, { kind: 'changed' });
  else if (code === 'not_open') store.setNote(key, { kind: 'elsewhere' });
  // `already_held`: the list shows the answer that waits, with the way to take it back.
  else if (code !== 'already_held') store.setNote(key, { kind: 'refused', reason });
  store.reread();
  return 'failed';
}

/** One after another, in the order given. One that is refused stops nothing; a hub that cannot be reached stops the rest. */
async function send(store: ActionStore, keys: string[]): Promise<void> {
  const waiting = keys.filter((key) => !store.getState().busy[key]);
  if (waiting.length === 0) return;
  for (const key of waiting) store.setBusy(key, true);
  let held = 0;
  let unreachable = false;
  for (const key of waiting) {
    if (unreachable) store.setNote(key, { kind: 'unreachable' });
    else {
      const outcome = await hold(store, key);
      if (outcome === 'held') held += 1;
      unreachable = outcome === 'unreachable';
    }
    store.setBusy(key, false);
  }
  const failed = waiting.length - held;
  store.announce(failed > 0 ? 'sentPartly' : 'sent', held, failed);
}

/** Takes one held answer back; true when it was. */
async function takeBack(store: ActionStore, key: string, held: Held): Promise<boolean> {
  store.setBusy(key, true);
  try {
    const { status, body } = await withTimeout((signal) => callApiWithStatus(
      'POST /api/held-answers/:id/cancel', { params: { id: held.id } }, { signal },
    ));
    const draft = store.getState().drafts[key];
    if (status === 200) {
      if (draft?.holdId === held.id) store.setDraft(key, { ...draft, holdId: null, accepted: false });
      store.setNote(key, null);
      store.setHeld(key, null);
      return true;
    }
    const { code, reason } = refusal(body, status);
    if (code === 'already_sending') {
      if (draft?.holdId === held.id) store.setDraft(key, null);
      store.setNote(key, { kind: 'alreadySent' });
    } else store.setNote(key, { kind: 'refused', reason });
    store.reread();
    return false;
  } catch {
    store.setNote(key, { kind: 'cancelFailed' });
    return false;
  } finally {
    store.setBusy(key, false);
  }
}

async function cancel(store: ActionStore, keys: string[]): Promise<void> {
  const { held, busy } = store.getState();
  const results = await Promise.all(keys.flatMap((key) => (
    held[key]?.state === 'held' && !busy[key] ? [takeBack(store, key, held[key])] : []
  )));
  const taken = results.filter(Boolean).length;
  if (taken < results.length) store.announce('notCancelled', results.length - taken);
  else if (taken > 0) store.announce('cancelled', taken);
}

/** Puts a returned answer away. */
async function dismiss(store: ActionStore, key: string): Promise<void> {
  const answer = store.getState().held[key];
  if (!answer || store.getState().busy[key]) return;
  store.setBusy(key, true);
  try {
    const { status, body } = await withTimeout((signal) => callApiWithStatus(
      'POST /api/held-answers/:id/dismiss', { params: { id: answer.id } }, { signal },
    ));
    if (status === 200) {
      if (store.getState().drafts[key]?.holdId === answer.id) store.setDraft(key, null);
      store.setNote(key, null);
      store.setHeld(key, null);
    } else {
      store.setNote(key, { kind: 'refused', reason: refusal(body, status).reason });
      store.reread();
    }
  } catch {
    store.setNote(key, { kind: 'unreachable' });
  } finally {
    store.setBusy(key, false);
  }
}

/** Sends a returned answer again, under a new ID, for the item as it is (which is as it was answered). */
async function resend(store: ActionStore, key: string): Promise<void> {
  const { list, held } = store.getState();
  const answer = held[key];
  const item = list?.items.find((candidate) => itemKey(candidate) === key);
  const choice = item?.choices.find((candidate) => sameAnswer(candidate.answer, answer?.answer));
  if (!item || !choice || item.rev !== answer.rev) return;
  store.setDraft(key, { rev: item.rev, choiceId: choice.id, answer: choice.answer, label: choice.label, holdId: null, accepted: false, returned: false });
  await send(store, [key]);
}

export function useSendAnswers(store: ActionStore) {
  return useMemo(() => ({
    send: (keys: string[]) => send(store, keys),
    cancel: (keys: string[]) => cancel(store, keys),
    dismiss: (key: string) => dismiss(store, key),
    resend: (key: string) => resend(store, key),
  }), [store]);
}

export type SendAnswers = ReturnType<typeof useSendAnswers>;
