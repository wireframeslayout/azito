import { useMemo } from 'react';
import type { RouteBody } from '@azito/contract';
import { callApiWithStatus } from '../../api/contractClient';
import { randomUuid } from '../../lib/uuid';
import type { ActionStore } from './actionStore';
import { itemKey, type Answer, type HeldAnswer } from './actionTypes';
import { draftOfAnswer, isBlankNote, noteLeft, sameContent, sentAnswer } from './draftAnswer';
import { canResend, isSendable } from './listModel';

/** After this a request counts as not answered: it is sent again with the same ID, which the hub takes once. */
const ANSWER_WAIT_MS = 10_000;

export async function withTimeout<T>(request: (signal: AbortSignal) => Promise<T>): Promise<T> {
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

type Outcome = 'held' | 'failed' | 'unreachable' | 'takenBack';

/** Sends the chosen answer of one item to be held. */
async function hold(store: ActionStore, key: string, as?: Answer): Promise<Outcome> {
  const { list, drafts, held } = store.getState();
  const item = list?.items.find((candidate) => itemKey(candidate) === key);
  const draft = drafts[key];
  if (!item || !draft) return 'failed';
  const opened = store.isOpened(key, draft.rev);
  if (!isSendable(item, draft, held[key], opened)) return 'failed';
  const holdId = draft.holdId!;
  store.setNote(key, null);
  store.neverSent.delete(holdId);
  const body = {
    id: holdId, source: item.source, itemId: item.itemId, rev: draft.rev, answer: sentAnswer({ answer: as ?? draft.answer, comment: draft.comment }), ...(opened && { openedDetail: true }),
  };
  const request = withTimeout((signal) => callApiWithStatus(
    'POST /api/held-answers',
    { body: body as unknown as RouteBody<'POST /api/held-answers'> },
    { signal },
  ));
  // Waited for by an undo that was faster than this; its failure is this function's to handle.
  store.inflight.set(holdId, request.catch(() => undefined));
  let response;
  try {
    response = await request;
  } catch {
    if (store.takenBack.has(holdId)) return 'takenBack';
    store.setNote(key, { kind: 'unreachable' });
    return 'unreachable';
  } finally {
    store.inflight.delete(holdId);
  }
  // Taken back before this reply came: what it says is no longer so.
  if (store.takenBack.has(holdId)) return 'takenBack';
  if (response.status === 200 || response.status === 201) {
    const answer = response.body as HeldAnswer;
    // The ID was used and taken back: the next send takes a new one.
    if (answer.state === 'cancelled' || answer.state === 'closed') {
      store.editSent(key, holdId, (current) => ({ ...current, holdId: null, accepted: false }));
      store.setNote(key, { kind: 'unreachable' });
      return 'failed';
    }
    if (answer.state === 'sent') {
      // Given already (a reply that was lost): nothing of it is left to keep.
      store.editSent(key, holdId, () => null);
      store.reread();
    } else {
      store.editSent(key, holdId, (current) => ({ ...current, accepted: true }));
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

/**
 * Lines an answer up to be sent, under an ID kept before anything goes out: a reply that is lost does not make a second answer,
 * and it can be taken back by that ID whether it has gone or not. Null when the item has no chosen answer.
 */
function lineUp(store: ActionStore, key: string): string | null {
  const shown = store.getState().drafts[key];
  if (!shown) return null;
  const draft = store.kept(key);
  // Another tab of the browser changed it, and this one has not shown it: what was not looked at is not sent.
  if (!draft || !sameContent(draft, shown)) {
    store.adopt(key);
    const kind = shown.answer?.action === 'done' ? 'pressAgain' : 'pressedChanged';
    store.setNote(key, { kind });
    store.announce(kind, 1);
    return null;
  }
  const holdId = draft.holdId ?? randomUuid();
  if (draft.holdId === null) store.neverSent.add(holdId);
  store.setDraft(key, { ...draft, holdId, accepted: false, returned: false });
  store.setSending(key, holdId);
  return holdId;
}

/**
 * One after another, in the order given. One that is refused stops nothing; a hub that cannot be reached stops the rest. `as`:
 * what goes of a single draft's answer, without what only the writing of it needs.
 */
async function send(store: ActionStore, keys: string[], as?: Answer): Promise<void> {
  const waiting = keys.flatMap((key) => {
    const { sending, acting } = store.getState();
    const id = sending[key] || acting[key] ? null : lineUp(store, key);
    return id ? [{ key, id }] : [];
  });
  if (waiting.length === 0) return;
  const outcomes: Outcome[] = [];
  let unreachable = false;
  for (const { key, id } of waiting) {
    // Taken out of the line meanwhile.
    if (store.getState().sending[key] !== id) continue;
    if (unreachable) store.setNote(key, { kind: 'unreachable' });
    const outcome: Outcome = unreachable ? 'unreachable' : await hold(store, key, as);
    outcomes.push(outcome);
    unreachable ||= outcome === 'unreachable';
    if (store.getState().sending[key] === id) store.setSending(key, null);
  }
  const held = outcomes.filter((outcome) => outcome === 'held').length;
  const failed = outcomes.filter((outcome) => outcome === 'failed' || outcome === 'unreachable').length;
  if (failed > 0) store.announce('sentPartly', held, failed);
  else if (held > 0) store.announce('sent', held);
}

const askToCancel = (id: string) => withTimeout((signal) => callApiWithStatus(
  'POST /api/held-answers/:id/cancel', { params: { id } }, { signal },
));

/** Takes back the answer the hub was given under `id`; true when it was. */
async function takeBack(store: ActionStore, key: string, id: string): Promise<boolean> {
  store.setActing(key, true);
  try {
    let response = await askToCancel(id);
    // The hub has not got the answer yet: ask again once the send is replied to.
    const sending = store.inflight.get(id);
    if (response.status === 404 && sending) {
      await sending;
      response = await askToCancel(id);
    }
    const { status, body } = response;
    // The hub does not have it and nothing is on its way there: it was only waiting its turn.
    const onlyInLine = status === 404 && !sending && store.getState().sending[key] === id;
    if (status === 200 || onlyInLine) {
      store.takenBack.add(id);
      if (store.getState().sending[key] === id) store.setSending(key, null);
      store.editSent(key, id, (current) => ({ ...current, holdId: null, accepted: false }));
      store.setNote(key, null);
      store.setHeld(key, null);
      return true;
    }
    const { code, reason } = refusal(body, status);
    if (code === 'already_sending') {
      // Its note stays until the hub says it was given.
      store.editSent(key, id, (current) => (current.comment ? current : null));
      if (store.getState().held[key]?.state !== 'returned') store.setNote(key, { kind: 'alreadySent' });
    } else store.setNote(key, { kind: 'refused', reason });
    store.reread();
    return false;
  } catch {
    store.setNote(key, { kind: 'cancelFailed' });
    // It may have been taken back all the same: the list tells.
    store.reread();
    return false;
  } finally {
    store.setActing(key, false);
  }
}

/** Takes back what is held, or on its way; what still waits its turn only leaves the line. Null when there is nothing to. */
function cancelOne(store: ActionStore, key: string): Promise<boolean> | null {
  const { held, sending, acting } = store.getState();
  if (acting[key]) return null;
  if (held[key]?.state === 'held') return takeBack(store, key, held[key].id);
  const id = sending[key];
  if (!id) return null;
  // An ID of an earlier send whose reply was lost may be with the hub, whatever waits here.
  if (!store.neverSent.has(id)) return takeBack(store, key, id);
  store.setSending(key, null);
  return Promise.resolve(true);
}

async function cancel(store: ActionStore, keys: string[]): Promise<void> {
  const results = await Promise.all(keys.flatMap((key) => cancelOne(store, key) ?? []));
  const taken = results.filter(Boolean).length;
  if (taken < results.length) store.announce('notCancelled', results.length - taken);
  else if (taken > 0) store.announce('cancelled', taken);
}

/** For this long after an answer is sent off, a press where it was sent from is the second of a double press. */
export const CANCEL_ARM_MS = 500;

/** The undo of a row or of the detail: it appears where the answer was just sent from. */
function cancelInPlace(store: ActionStore, key: string): void {
  const { held, sending } = store.getState();
  const id = held[key]?.state === 'held' ? held[key].id : sending[key];
  const sentAt = id === undefined ? undefined : store.sentAt.get(id);
  if (sentAt === undefined || performance.now() - sentAt >= CANCEL_ARM_MS) void cancel(store, [key]);
}

/** Puts a returned answer away. */
async function dismiss(store: ActionStore, key: string): Promise<void> {
  const answer = store.getState().held[key];
  if (!answer || store.getState().acting[key]) return;
  store.setActing(key, true);
  try {
    const { status, body } = await withTimeout((signal) => callApiWithStatus(
      'POST /api/held-answers/:id/dismiss', { params: { id: answer.id } }, { signal },
    ));
    if (status === 200) {
      store.editSent(key, answer.id, noteLeft);
      // A note erased over this answer says nothing without it.
      const draft = store.getState().drafts[key];
      if (draft && isBlankNote(draft)) store.setDraft(key, null);
      store.setNote(key, null);
      store.setHeld(key, null);
    } else {
      store.setNote(key, { kind: 'refused', reason: refusal(body, status).reason });
      store.reread();
    }
  } catch {
    store.setNote(key, { kind: 'unreachable' });
  } finally {
    store.setActing(key, false);
  }
}

/** Sends a returned answer again, under a new ID, for the item as it is (which is as it was answered). */
async function resend(store: ActionStore, key: string): Promise<void> {
  const { list, drafts, held } = store.getState();
  const answer = held[key];
  const item = list?.items.find((candidate) => itemKey(candidate) === key);
  if (!item || !canResend(item, drafts[key], answer)) return;
  const current = store.kept(key);
  // Written on in another tab of the browser since: that is shown, and not written over.
  if (current && current.holdId !== answer.id) return store.adopt(key);
  store.setDraft(key, draftOfAnswer(item, answer.rev, answer.answer!));
  await send(store, [key]);
}

export function useSendAnswers(store: ActionStore) {
  return useMemo(() => ({
    send: (keys: string[], as?: Answer) => send(store, keys, as),
    cancel: (keys: string[]) => cancel(store, keys),
    cancelInPlace: (key: string) => cancelInPlace(store, key),
    dismiss: (key: string) => dismiss(store, key),
    resend: (key: string) => resend(store, key),
  }), [store]);
}

export type SendAnswers = ReturnType<typeof useSendAnswers>;
