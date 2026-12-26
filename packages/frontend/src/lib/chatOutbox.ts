/**
 * The messages of a conversation that the hub is not yet known to have: each with the ID it is sent under, kept in this
 * browser in the order they were written, and shared by its tabs. The hub accepts an ID once, so a message whose outcome is
 * not known stays here and goes out again under the same ID: it is never turned back into text of the input, which would
 * lose the ID and make a second message of it. Only a message the hub refused at its first sending, and those behind it that
 * were never sent, go back to the input.
 */
import { clearDraft, loadDraft } from '../components/transcript/transcriptDrafts';
import { randomUuid } from './uuid';

export interface Outgoing {
  /** The ID it is sent and recorded under. */
  id: string;
  text: string;
  /** When it was written. */
  at: string;
  /** How often it has been sent, by any tab. */
  attempts: number;
  /** When it was last sent (ms). Null: never. */
  postedAt: number | null;
  /** The hub has it; shown from here until the hub lists it. */
  accepted: boolean;
  /** Why it is not known whether it arrived. */
  error: string | null;
  /** This tab is sending it now. Not kept. */
  sending: boolean;
}

/** `refused`: the hub did not write it down. `unknown`: whether it did cannot be told. */
export type Posted = { accepted: true } | { refused: string } | { unknown: string };

/** Null: accepted. `returned`: nothing to do here (kept in the list, or given back with an earlier one). */
export type Submitted = null | 'returned' | { error: string; restore: string };

export interface OutboxHandlers {
  post: (message: { id: string; text: string }) => Promise<Posted>;
  /** A refusal nobody waits for (sent after a reload, or on a press): the text goes back to the input. */
  refused: (error: string, restore: string) => void;
}

export const TEXT_SEPARATOR = '\n\n';

/** An older one is not sent again by itself: the person says whether it is still wanted. */
export const RESEND_LIMIT_MS = 10 * 60_000;

interface Box {
  raw: string | null;
  items: Outgoing[];
  handlers: OutboxHandlers | null;
  pumping: boolean;
  inflight: string | null;
  /** May be sent although its outcome is not known or it is old. */
  retry: Set<string>;
  waiters: Map<string, (outcome: Submitted) => void>;
  listeners: Set<() => void>;
}

const boxes = new Map<number, Box>();
const PREFIX = 'azito:chat-outbox:';
const key = (sessionId: number) => `${PREFIX}${sessionId}`;

function parse(raw: string | null): Outgoing[] {
  try {
    const value = JSON.parse(raw ?? '[]') as unknown;
    return Array.isArray(value) ? (value as Outgoing[]).filter((item) => typeof item?.id === 'string' && typeof item.text === 'string') : [];
  } catch {
    return [];
  }
}

function stored(sessionId: number): string | null {
  try {
    return localStorage.getItem(key(sessionId));
  } catch {
    return null;
  }
}

function boxOf(sessionId: number): Box {
  let box = boxes.get(sessionId);
  if (!box) {
    const raw = stored(sessionId);
    box = { raw, items: parse(raw), handlers: null, pumping: false, inflight: null, retry: new Set(), waiters: new Map(), listeners: new Set() };
    boxes.set(sessionId, box);
  }
  return box;
}

/** What is kept now: another tab may have changed it. */
const read = (sessionId: number): Outgoing[] => parse(stored(sessionId));

function publish(sessionId: number, items: Outgoing[]): void {
  const box = boxOf(sessionId);
  box.items = items.map((item) => ({ ...item, sending: item.id === box.inflight }));
  for (const listener of box.listeners) listener();
}

/** False when it could not be kept. */
function write(sessionId: number, items: Outgoing[]): boolean {
  const box = boxOf(sessionId);
  let kept = true;
  try {
    if (items.length === 0) localStorage.removeItem(key(sessionId));
    else localStorage.setItem(key(sessionId), JSON.stringify(items.map(({ sending: _sending, ...item }) => item)));
  } catch {
    kept = false;
  }
  box.raw = stored(sessionId);
  publish(sessionId, items);
  return kept;
}

const change = (sessionId: number, id: string, patch: Partial<Outgoing>) =>
  write(sessionId, read(sessionId).map((item) => (item.id === id ? { ...item, ...patch } : item)));

export const outgoingOf = (sessionId: number): readonly Outgoing[] => boxOf(sessionId).items;

export function subscribeOutbox(sessionId: number, listener: () => void): () => void {
  const box = boxOf(sessionId);
  box.listeners.add(listener);
  const fromOtherTab = (event: StorageEvent) => {
    if (event.key !== key(sessionId) || stored(sessionId) === box.raw) return;
    box.raw = stored(sessionId);
    publish(sessionId, read(sessionId));
  };
  window.addEventListener('storage', fromOtherTab);
  return () => { box.listeners.delete(listener); window.removeEventListener('storage', fromOtherTab); };
}

function add(sessionId: number, message: { id: string; text: string }, at: string): boolean {
  const before = read(sessionId);
  const item: Outgoing = { ...message, at, attempts: 0, postedAt: null, accepted: false, error: null, sending: false };
  if (write(sessionId, [...before, item])) return true;
  publish(sessionId, before);
  return false;
}

/** For a message written where there is no input yet (a new conversation's first). False: it could not be kept. */
export function enqueue(sessionId: number, text: string): boolean {
  return add(sessionId, { id: randomUuid(), text }, new Date().toISOString());
}

/** What the version before this one kept: one message with its ID, also left in the input as its draft. */
function takeOver(sessionId: number): void {
  const old = `azito:chat-pending:${sessionId}`;
  try {
    const value = JSON.parse(localStorage.getItem(old) ?? 'null') as { id?: unknown; text?: unknown } | null;
    if (!value || typeof value.id !== 'string' || typeof value.text !== 'string') return;
    // Its age is not known, so it is not sent again by itself.
    if (!read(sessionId).some((item) => item.id === value.id) && !add(sessionId, { id: value.id, text: value.text }, new Date(0).toISOString())) return;
    change(sessionId, value.id, { attempts: 1 });
    const draft = `session-${sessionId}`;
    if (loadDraft(draft).trim() === value.text.trim()) clearDraft(draft);
    localStorage.removeItem(old);
  } catch {
    // Unreadable: left where it is.
  }
}

const settle = (box: Box, id: string, outcome: Submitted) => {
  box.waiters.get(id)?.(outcome);
  box.waiters.delete(id);
};

/** The hub refused `id`. At its first sending nothing has it, so it goes back to the input with what was never sent behind it. */
function refuse(sessionId: number, id: string, error: string): boolean {
  const box = boxOf(sessionId);
  const items = read(sessionId);
  const at = items.findIndex((item) => item.id === id);
  if (at < 0) return true;
  if (items[at].attempts > 1) {
    // An earlier sending may have arrived: the ID must not be lost.
    change(sessionId, id, { error });
    return false;
  }
  const back = items.filter((item, index) => index === at || (index > at && !item.accepted && item.attempts === 0));
  write(sessionId, items.filter((item) => !back.includes(item)));
  const restore = back.map((item) => item.text).join(TEXT_SEPARATOR);
  const waiter = box.waiters.get(id);
  if (waiter) settle(box, id, { error, restore });
  else box.handlers?.refused(error, restore);
  for (const item of back) settle(box, item.id, 'returned');
  return true;
}

/** Sends what is not accepted yet, one after another and in order; stops at one whose outcome is not known. */
async function pump(sessionId: number): Promise<void> {
  const box = boxOf(sessionId);
  if (box.pumping || !box.handlers) return;
  box.pumping = true;
  for (;;) {
    const item = read(sessionId).find((other) => !other.accepted);
    if (!item) break;
    const old = Date.now() - Date.parse(item.at) > RESEND_LIMIT_MS;
    if ((item.error !== null || old) && !box.retry.has(item.id)) break;
    box.retry.delete(item.id);
    box.inflight = item.id;
    change(sessionId, item.id, { attempts: item.attempts + 1, postedAt: Date.now(), error: null });
    let posted: Posted;
    try {
      posted = await box.handlers.post({ id: item.id, text: item.text });
    } catch (err) {
      posted = { unknown: err instanceof Error ? err.message : String(err) };
    }
    box.inflight = null;
    if ('accepted' in posted) {
      change(sessionId, item.id, { accepted: true, error: null });
      settle(box, item.id, null);
    } else if ('refused' in posted) {
      if (!refuse(sessionId, item.id, posted.refused)) break;
    } else {
      change(sessionId, item.id, { error: posted.unknown });
      break;
    }
  }
  box.pumping = false;
  publish(sessionId, read(sessionId));
  // Whoever still waits has its message kept in the list.
  for (const id of [...box.waiters.keys()]) settle(box, id, 'returned');
}

/** The view of the conversation says how to send; what is left from before and not old goes out again under its ID. */
export function connectOutbox(sessionId: number, handlers: OutboxHandlers): void {
  const box = boxOf(sessionId);
  box.handlers = handlers;
  takeOver(sessionId);
  for (const item of read(sessionId)) if (!item.accepted && Date.now() - Date.parse(item.at) <= RESEND_LIMIT_MS) box.retry.add(item.id);
  void pump(sessionId);
}

/** `cannotKeep`: said when this browser cannot keep it, and then it is not sent (a reload would lose its ID). */
export function submit(sessionId: number, text: string, cannotKeep: string): Promise<Submitted> {
  const id = randomUuid();
  if (!add(sessionId, { id, text }, new Date().toISOString())) return Promise.resolve({ error: cannotKeep, restore: text });
  const outcome = new Promise<Submitted>((resolve) => boxOf(sessionId).waiters.set(id, resolve));
  void pump(sessionId);
  return outcome;
}

/** The person asks for it: under the same ID. */
export function resend(sessionId: number, id: string): void {
  boxOf(sessionId).retry.add(id);
  change(sessionId, id, { error: null });
  void pump(sessionId);
}

export function discard(sessionId: number, id: string): void {
  write(sessionId, read(sessionId).filter((item) => item.id !== id));
  void pump(sessionId);
}

/** The hub or the record of the conversation has these: they are shown from there. */
export function forgetListed(sessionId: number, ids: ReadonlySet<string>): void {
  const items = read(sessionId);
  if (!items.some((item) => ids.has(item.id))) return;
  const box = boxOf(sessionId);
  write(sessionId, items.filter((item) => !ids.has(item.id)));
  for (const id of ids) settle(box, id, null);
  void pump(sessionId);
}

/** For tests: as after a reload of the page (what is kept stays). */
export function resetOutbox(): void {
  boxes.clear();
}
