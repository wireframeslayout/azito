// The inputs that hold text under each backup key, so that what a send or an upload brings after its input is gone
// reaches the inputs that are here and the backup. Kept in memory: a reload starts over.

import { appendPaths } from '../../lib/windowAttachment';
import { loadDraft, saveDraft } from './transcriptDrafts';
import { withoutSpan, type Span } from './sentSpan';

/** One send: what stood in the input, and what stays in its place when it is taken. */
export interface Send {
  sent: string;
  rest: string;
}

export interface DraftHolder {
  /** Whose uploads reach this input: its own, and those of inputs whose text it took over. */
  lines: Set<object>;
  /** Where each send without an answer stands in this input's text; gone once the sent part was edited. */
  marks: Map<Send, Span>;
  text: () => string;
  /** The text is the one read from the backup, untouched. */
  isUntouched: () => boolean;
  takeSent: (send: Send) => void;
  addPaths: (paths: readonly string[]) => void;
}

interface Slot {
  holders: Set<DraftHolder>;
  /** What was last written to the backup, and where unanswered sends stand in it. */
  backup: { text: string; marks: Map<Send, Span> } | null;
  /** Texts that inputs had when they went away, with the lines an input taking one over continues. */
  departed: Map<string, Set<object>>;
}

const slots = new Map<string, Slot>();

function slotOf(key: string): Slot {
  const found = slots.get(key);
  if (found) return found;
  const slot: Slot = { holders: new Set(), backup: null, departed: new Map() };
  slots.set(key, slot);
  return slot;
}

/** An input has read its backup and is here now. */
export function joinDrafts(key: string, holder: DraftHolder): void {
  const slot = slotOf(key);
  const text = holder.text();
  for (const line of slot.departed.get(text) ?? []) holder.lines.add(line);
  if (slot.backup?.text === text) for (const [send, span] of slot.backup.marks) holder.marks.set(send, span);
  slot.holders.add(holder);
}

export function leaveDrafts(key: string, holder: DraftHolder): void {
  const slot = slotOf(key);
  slot.holders.delete(holder);
  slot.departed.set(holder.text(), new Set([...(slot.departed.get(holder.text()) ?? []), ...holder.lines]));
}

export function noteBackup(key: string, text: string, marks: ReadonlyMap<Send, Span>): void {
  slotOf(key).backup = { text, marks: new Map(marks) };
}

/** `from` has written its backup and sends what stands in it. */
export function startSend(key: string, from: DraftHolder, send: Send): void {
  const slot = slotOf(key);
  const whole = { start: 0, end: send.sent.length };
  from.marks.set(send, whole);
  // Another input that only read the same text holds the sent text too.
  for (const holder of slot.holders) {
    if (holder !== from && holder.isUntouched() && holder.text() === send.sent) holder.marks.set(send, whole);
  }
  if (loadDraft(key) === send.sent) {
    slot.backup = { text: send.sent, marks: new Map([...(slot.backup?.text === send.sent ? slot.backup.marks : []), [send, whole]]) };
  }
}

/** The answer of a send: a taken one leaves the inputs that hold it, and the backup, whoever is still here. */
export function finishSend(key: string, send: Send, taken: boolean): void {
  const slot = slotOf(key);
  for (const holder of slot.holders) {
    if (taken && holder.marks.has(send)) holder.takeSent(send);
    holder.marks.delete(send);
  }
  const { backup } = slot;
  const span = backup?.marks.get(send);
  backup?.marks.delete(send);
  if (!taken || !backup || !span || loadDraft(key) !== backup.text) return;
  const text = withoutSpan(backup.text, span, send.rest);
  if (saveDraft(key, text)) moveDeparted(slot, backup.text, text);
  backup.text = text;
}

function moveDeparted(slot: Slot, from: string, to: string): void {
  const lines = slot.departed.get(from);
  if (!lines || from === to) return;
  slot.departed.delete(from);
  slot.departed.set(to, new Set([...(slot.departed.get(to) ?? []), ...lines]));
}

/**
 * Paths of an upload whose input is gone: to an input that took its text over, otherwise to the backup. An input with
 * text of its own is not given them, so it cannot write over the text they belong to.
 */
export function deliverPaths(key: string, line: object, paths: readonly string[]): void {
  const slot = slotOf(key);
  const heirs = [...slot.holders].filter((holder) => holder.lines.has(line));
  if (heirs.length > 0) {
    heirs[heirs.length - 1].addPaths(paths);
    return;
  }
  const stored = loadDraft(key);
  const text = appendPaths(stored, paths);
  if (!saveDraft(key, text)) return;
  if (slot.backup?.text === stored) slot.backup.text = text;
  slot.departed.set(text, new Set([...(slot.departed.get(text) ?? []), ...(slot.departed.get(stored) ?? []), line]));
}
