/**
 * The messages of a conversation that are on their way to the hub. Kept outside the view, so that leaving the tab does not
 * lose sight of them, and sent one after another, so that they arrive in the order they were written. Those not sent yet are
 * also kept across a reload, as text to put back into the input.
 */
export interface Outgoing {
  key: string;
  text: string;
  /** Set once the hub has accepted it: the ID it is recorded under. */
  commandId: string | null;
  /** When it was written, as the entry it is shown as says. */
  at: string;
}

/** `commandId`: accepted. `error`: not sent, or its outcome is not known. */
export type Posted = { commandId: string } | { error: string };

/** Null: accepted. `returned`: taken back with an earlier one that failed. Otherwise why, and the text to put back. */
export type Submitted = null | 'returned' | { error: string; restore: string };

interface Box {
  items: Outgoing[];
  /** Ends when the last one handed in has been dealt with. */
  chain: Promise<unknown>;
  listeners: Set<() => void>;
}

const boxes = new Map<number, Box>();
const queuedKey = (sessionId: number) => `azito:chat-queued:${sessionId}`;
let sequence = 0;

function boxOf(sessionId: number): Box {
  let box = boxes.get(sessionId);
  if (!box) boxes.set(sessionId, box = { items: [], chain: Promise.resolve(), listeners: new Set() });
  return box;
}

const firstMessages = new Map<number, string>();

/** The message written where the conversation was started: its view sends it when it opens. */
export function setFirstMessage(sessionId: number, text: string): void {
  firstMessages.set(sessionId, text);
}

/** Once: null when there is none, or it has been taken. */
export function takeFirstMessage(sessionId: number): string | null {
  const text = firstMessages.get(sessionId) ?? null;
  firstMessages.delete(sessionId);
  return text;
}

export const TEXT_SEPARATOR = '\n\n';

/**
 * `text` without `message`, where that stands in it as a message of its own (from the start or a separator, to the end or a
 * separator), as messages given back to the input do. Null when it is not there.
 */
export function withoutMessage(text: string, message: string): string | null {
  for (let at = text.indexOf(message); at >= 0; at = text.indexOf(message, at + 1)) {
    const end = at + message.length;
    const before = text.slice(0, at);
    const after = text.slice(end);
    if ((before !== '' && !before.endsWith(TEXT_SEPARATOR)) || (after !== '' && !after.startsWith(TEXT_SEPARATOR))) continue;
    if (after !== '') return before + after.slice(TEXT_SEPARATOR.length);
    return before.slice(0, Math.max(0, before.length - TEXT_SEPARATOR.length));
  }
  return null;
}

export const outgoingOf = (sessionId: number): readonly Outgoing[] => boxOf(sessionId).items;

export function subscribeOutbox(sessionId: number, listener: () => void): () => void {
  const box = boxOf(sessionId);
  box.listeners.add(listener);
  return () => { box.listeners.delete(listener); };
}

function replace(sessionId: number, items: Outgoing[]): void {
  const box = boxOf(sessionId);
  box.items = items;
  try {
    // The first one that is not accepted is being sent: it is kept with its ID (`pendingSend`), the ones behind it here.
    const waiting = items.filter((item) => item.commandId === null).slice(1).map((item) => item.text);
    if (waiting.length > 0) localStorage.setItem(queuedKey(sessionId), JSON.stringify(waiting));
    else localStorage.removeItem(queuedKey(sessionId));
  } catch {
    // No room: a reload then loses what was not sent yet.
  }
  for (const listener of box.listeners) listener();
}

/** What was written and never sent before a reload; forgotten once taken. */
export function takeUnsent(sessionId: number): string[] {
  if (boxOf(sessionId).items.length > 0) return [];
  try {
    const value = JSON.parse(localStorage.getItem(queuedKey(sessionId)) ?? '[]') as unknown;
    localStorage.removeItem(queuedKey(sessionId));
    return Array.isArray(value) ? value.filter((text): text is string => typeof text === 'string') : [];
  } catch {
    return [];
  }
}

export function submit(sessionId: number, text: string, post: (text: string) => Promise<Posted>): Promise<Submitted> {
  const box = boxOf(sessionId);
  const item: Outgoing = { key: `outgoing-${++sequence}`, text, commandId: null, at: new Date().toISOString() };
  replace(sessionId, [...box.items, item]);
  const run = box.chain.then(async (): Promise<Submitted> => {
    if (!box.items.some((other) => other.key === item.key)) return 'returned';
    const posted = await post(text);
    if ('commandId' in posted) {
      replace(sessionId, box.items.map((other) => (other.key === item.key ? { ...other, commandId: posted.commandId } : other)));
      return null;
    }
    // What is behind it is not sent ahead of it: all of it goes back, in order.
    const unsent = box.items.filter((other) => other.commandId === null);
    replace(sessionId, box.items.filter((other) => other.commandId !== null));
    return { error: posted.error, restore: unsent.map((other) => other.text).join(TEXT_SEPARATOR) };
  });
  box.chain = run.catch(() => undefined);
  return run;
}

/** The hub lists these now: they are shown from its record. */
export function forgetListed(sessionId: number, commandIds: ReadonlySet<string>): void {
  const box = boxOf(sessionId);
  if (box.items.some((item) => item.commandId !== null && commandIds.has(item.commandId))) {
    replace(sessionId, box.items.filter((item) => item.commandId === null || !commandIds.has(item.commandId)));
  }
}

/** For tests: nothing is on its way. */
export function resetOutbox(): void {
  boxes.clear();
  firstMessages.clear();
}
