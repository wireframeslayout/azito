/**
 * The messages of a conversation that the hub is not yet known to have: each with the ID it is sent under, kept in this
 * browser under a key of its own (so that tabs do not overwrite one another), and sent in the order they were written.
 * One tab at a time sends those of a conversation (`navigator.locks`); when it is closed, another one takes over. Where
 * the browser has no locks (a page over plain http), tabs may send the same one at once, which the ID makes harmless. The hub accepts an ID once, so a message whose outcome is
 * not known stays here and goes out again under the same ID: it is never turned back into text of the input, which would
 * lose the ID and make a second message of it. Only a message the hub refused at its first sending, and those behind it that
 * were never sent, go back to the input; so does one refused later in a way that says the hub has no record of its ID
 * (`unrecorded`). Those never sent also go back when the hub is rolled back: a page loaded after it must not send them.
 */
import { HubRolledBackError, isHubRolledBack } from '../api/hubVersion';
import { conversationWritesClosed } from './browserScope';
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
/** `unrecorded`: refused after the hub looked for the ID, so no earlier sending of it arrived either. */
/** `unsent`: given up in this browser, before a byte of it left. */
export type Posted = { accepted: true } | { refused: string; unrecorded?: boolean } | { unknown: string } | { unsent: string };

/** Null: accepted. `returned`: nothing to do here (kept in the list, or given back with an earlier one). */
export type Submitted = null | 'returned' | { error: string; restore: readonly string[] };

export interface OutboxHandlers {
  post: (message: { id: string; text: string }) => Promise<Posted>;
  /** A refusal nobody waits for (sent after a reload, or on a press): the text goes back to the input. */
  refused: (error: string, restore: readonly string[]) => void;
}

export const TEXT_SEPARATOR = '\n\n';

/** An older one is not sent again by itself: the person says whether it is still wanted. */
export const RESEND_LIMIT_MS = 10 * 60_000;

interface Box {
  items: Outgoing[];
  handlers: OutboxHandlers | null;
  pumping: boolean;
  /** Asked for another look while one was under way. */
  again: boolean;
  inflight: string | null;
  /** May be sent although its outcome is not known or it is old. */
  retry: Set<string>;
  waiters: Map<string, (outcome: Submitted) => void>;
  listeners: Set<() => void>;
}

const boxes = new Map<number, Box>();
const KEY_PREFIX = 'azito:chat-outbox:';
const prefix = (sessionId: number) => `${KEY_PREFIX}${sessionId}:`;
const keyOf = (sessionId: number, item: Pick<Outgoing, 'at' | 'id'>) => `${prefix(sessionId)}${item.at}:${item.id}`;
let lastWritten = 0;

function parse(raw: string | null): Outgoing | null {
  try {
    const value = JSON.parse(raw ?? 'null') as Outgoing | null;
    return typeof value?.id === 'string' && typeof value.text === 'string' && typeof value.at === 'string' ? value : null;
  } catch {
    return null;
  }
}

/** What is kept now, in the order written: another tab may have changed it. */
function read(sessionId: number): Outgoing[] {
  const start = prefix(sessionId);
  const items: Outgoing[] = [];
  try {
    for (let index = 0; index < localStorage.length; index++) {
      const name = localStorage.key(index);
      if (!name?.startsWith(start)) continue;
      const item = parse(localStorage.getItem(name));
      if (item) items.push(item);
    }
  } catch {
    return [];
  }
  return items.sort((a, b) => a.at.localeCompare(b.at) || a.id.localeCompare(b.id));
}

function boxOf(sessionId: number): Box {
  let box = boxes.get(sessionId);
  if (!box) {
    box = { items: read(sessionId), handlers: null, pumping: false, again: false, inflight: null, retry: new Set(), waiters: new Map(), listeners: new Set() };
    boxes.set(sessionId, box);
  }
  return box;
}

/** Messages of all conversations that the hub is not known to have. */
export function unsentOutboxCount(): number {
  return Object.keys(localStorage)
    .filter((name) => name.startsWith(KEY_PREFIX))
    .filter((name) => parse(localStorage.getItem(name))?.accepted === false).length;
}

/** Tells the view what is kept now. */
function publish(sessionId: number): void {
  const box = boxOf(sessionId);
  box.items = read(sessionId).map((item) => ({ ...item, sending: item.id === box.inflight }));
  for (const listener of box.listeners) listener();
}

/** False when it could not be kept. */
function store(sessionId: number, item: Outgoing): boolean {
  const { sending: _sending, ...kept } = item;
  if (conversationWritesClosed()) return false;
  try {
    localStorage.setItem(keyOf(sessionId, item), JSON.stringify(kept));
    return true;
  } catch {
    return false;
  }
}

/** Only while it is there: a late answer must not bring back a message another tab has finished with. */
function change(sessionId: number, id: string, patch: Partial<Outgoing>): void {
  // More than one where two tabs kept the same message at once.
  for (const item of read(sessionId).filter((other) => other.id === id)) store(sessionId, { ...item, ...patch });
  publish(sessionId);
}

function remove(sessionId: number, items: readonly Outgoing[]): void {
  for (const item of items) localStorage.removeItem(keyOf(sessionId, item));
  publish(sessionId);
}

export const outgoingOf = (sessionId: number): readonly Outgoing[] => boxOf(sessionId).items;

export function subscribeOutbox(sessionId: number, listener: () => void): () => void {
  const box = boxOf(sessionId);
  box.listeners.add(listener);
  const fromOtherTab = (event: StorageEvent) => {
    if (!event.key?.startsWith(prefix(sessionId))) return;
    publish(sessionId);
    // Waits for its turn to send, to take over if the tab that sends is closed. Without locks it would send alongside.
    if (navigator.locks) void pump(sessionId);
  };
  window.addEventListener('storage', fromOtherTab);
  return () => { box.listeners.delete(listener); window.removeEventListener('storage', fromOtherTab); };
}

function add(sessionId: number, message: { id: string; text: string }): boolean {
  if (isHubRolledBack()) return false;
  // Never the same moment twice in a tab: the order of two messages is the order of their times.
  lastWritten = Math.max(Date.now(), lastWritten + 1);
  const item: Outgoing = { ...message, at: new Date(lastWritten).toISOString(), attempts: 0, postedAt: null, accepted: false, error: null, sending: false };
  const kept = store(sessionId, item);
  publish(sessionId);
  return kept;
}

/**
 * For a message written where there is no input yet (a new conversation's first). Under an ID that is kept already, it is
 * that message: it is kept and sent once. False: it could not be kept.
 */
export function enqueue(sessionId: number, text: string, id: string): boolean {
  return read(sessionId).some((item) => item.id === id) || add(sessionId, { id, text });
}

/** After `enqueue`: a view of the conversation that is out already has nothing else to tell it to send. */
export function sendQueued(sessionId: number): void {
  void pump(sessionId);
}

const settle = (box: Box, id: string, outcome: Submitted) => {
  box.waiters.get(id)?.(outcome);
  box.waiters.delete(id);
};

/** The hub refused `id`. Where nothing has it (its first sending, or `unrecorded`), it goes back to the input with what was never sent behind it. */
function refuse(sessionId: number, id: string, error: string, unrecorded = false): boolean {
  const box = boxOf(sessionId);
  const items = read(sessionId);
  const at = items.findIndex((item) => item.id === id);
  if (at < 0) return true;
  if (items[at].attempts > 1 && !unrecorded) {
    // An earlier sending may have arrived: the ID must not be lost.
    change(sessionId, id, { error });
    return false;
  }
  const back = items.filter((item, index) => index === at || (index > at && !item.accepted && item.attempts === 0));
  handBack(sessionId, back, error, (restore) => box.handlers?.refused(error, restore));
  return true;
}

/** Takes them off what is kept and gives their texts to whoever waits for one of them, else to `elsewhere`. */
function handBack(sessionId: number, back: readonly Outgoing[], error: string, elsewhere: (restore: readonly string[]) => void): void {
  if (back.length === 0) return;
  const box = boxOf(sessionId);
  remove(sessionId, back);
  // One by one: each has its own attached paths behind it.
  const restore = back.map((item) => item.text);
  const waited = back.find((item) => box.waiters.has(item.id));
  if (waited) settle(box, waited.id, { error, restore });
  else elsewhere(restore);
  for (const item of back) settle(box, item.id, 'returned');
}

const neverSent = (sessionId: number): Outgoing[] => read(sessionId).filter((item) => !item.accepted && item.attempts === 0);

/** Every conversation's never sent ones, shown here or not: `elsewhere` takes those nobody waits for. */
export function returnAllUnsent(error: string, elsewhere: (sessionId: number, restore: readonly string[]) => void): void {
  const kept = new Set<number>();
  for (let index = 0; index < localStorage.length; index++) {
    const found = /^azito:chat-outbox:(\d+):/.exec(localStorage.key(index) ?? '');
    if (found) kept.add(Number(found[1]));
  }
  for (const sessionId of kept) {
    const giveBack = () => handBack(sessionId, neverSent(sessionId), error, (restore) => elsewhere(sessionId, restore));
    // In the conversation's turn, as sending is: another tab may be sending one of them now, or giving them back itself.
    // The turn is this tab's own while it waits for an answer, which may take long: what is behind is not left till then.
    if (boxOf(sessionId).inflight !== null) giveBack();
    else void inTurn(sessionId, giveBack);
  }
}

/** One tab at a time for a conversation. Without locks (plain http) there is no telling the tabs apart. */
async function inTurn(sessionId: number, work: () => void | Promise<void>): Promise<void> {
  await (navigator.locks ? navigator.locks.request(`azito:chat-outbox:${sessionId}`, async () => { await work(); }) : work());
}

/** Sends what is not accepted yet, one after another and in order; stops at one whose outcome is not known. */
async function send(sessionId: number, box: Box, handlers: OutboxHandlers): Promise<void> {
  for (;;) {
    const item = read(sessionId).find((other) => !other.accepted);
    if (!item) return;
    const old = Date.now() - Date.parse(item.at) > RESEND_LIMIT_MS;
    if ((item.error !== null || old) && !box.retry.has(item.id)) return;
    box.retry.delete(item.id);
    box.inflight = item.id;
    change(sessionId, item.id, { attempts: item.attempts + 1, postedAt: Date.now(), error: null });
    let posted: Posted;
    try {
      posted = await handlers.post({ id: item.id, text: item.text });
    } catch (err) {
      posted = { unknown: err instanceof Error ? err.message : String(err) };
    }
    box.inflight = null;
    if ('accepted' in posted) {
      change(sessionId, item.id, { accepted: true, error: null });
      settle(box, item.id, null);
    } else if ('refused' in posted) {
      if (!refuse(sessionId, item.id, posted.refused, posted.unrecorded)) return;
    } else if ('unsent' in posted) {
      // Not a byte left: this attempt does not count. What an earlier one sent stays; the rest goes back.
      change(sessionId, item.id, { attempts: item.attempts, postedAt: item.postedAt, error: item.attempts > 0 ? posted.unsent : null });
      handBack(sessionId, neverSent(sessionId), posted.unsent, (restore) => handlers.refused(posted.unsent, restore));
      return;
    } else {
      change(sessionId, item.id, { error: posted.unknown });
      return;
    }
  }
}

/** Sends in this tab's turn. */
async function pump(sessionId: number): Promise<void> {
  const box = boxOf(sessionId);
  const { handlers } = box;
  if (!handlers) return;
  if (box.pumping) { box.again = true; return; }
  box.pumping = true;
  const turn = async () => {
    try {
      // What is asked for while the last look is ending must not be left behind.
      do {
        box.again = false;
        await send(sessionId, box, handlers);
      } while (box.again);
    } finally {
      // Before the turn is given up, so that what is written from now on asks for another one.
      box.pumping = false;
      publish(sessionId);
      // Whoever still waits: accepted (another tab may have sent it), or kept in the list or given back there.
      const items = read(sessionId);
      for (const id of [...box.waiters.keys()]) settle(box, id, items.find((item) => item.id === id)?.accepted ? null : 'returned');
    }
  };
  await inTurn(sessionId, turn);
}

/**
 * The view of the conversation says how to send; what is left from before and not old goes out again under its ID.
 * Settles when this round of sending has ended.
 */
export function connectOutbox(sessionId: number, handlers: OutboxHandlers): Promise<void> {
  const box = boxOf(sessionId);
  box.handlers = handlers;
  // Kept by builds before the first release with chats, in another form: not read.
  localStorage.removeItem(`azito:chat-pending:${sessionId}`);
  for (const item of read(sessionId)) if (!item.accepted && Date.now() - Date.parse(item.at) <= RESEND_LIMIT_MS) box.retry.add(item.id);
  return pump(sessionId);
}

/** `cannotKeep`: said when this browser cannot keep it, and then it is not sent (a reload would lose its ID). */
export function submit(sessionId: number, text: string, cannotKeep: string): Promise<Submitted> {
  const id = randomUuid();
  if (!add(sessionId, { id, text })) {
    return Promise.resolve({ error: isHubRolledBack() ? new HubRolledBackError(false).message : cannotKeep, restore: [text] });
  }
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
  remove(sessionId, read(sessionId).filter((item) => item.id === id));
  void pump(sessionId);
}

/** The hub or the record of the conversation has these: they are shown from there. */
export function forgetListed(sessionId: number, ids: ReadonlySet<string>): void {
  const listed = read(sessionId).filter((item) => ids.has(item.id));
  if (listed.length === 0) return;
  const box = boxOf(sessionId);
  remove(sessionId, listed);
  for (const item of listed) settle(box, item.id, null);
  void pump(sessionId);
}

/** For tests: as after a reload of the page (what is kept stays). */
export function resetOutbox(): void {
  boxes.clear();
}
