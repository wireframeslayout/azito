// What the actions screens share: the list as last read, the chosen answers, and what became of sending them. One store for all
// its tabs and the sidebar, outside React, so that choosing in one row redraws that row only.

import {
  itemKey, sameAnswer, withDeadline, type Answer, type DetailRead, type Held, type HeldAnswer, type WaitingItem, type WaitingRead,
} from './actionTypes';
import { loadDrafts, loadDraftsOnOpen, mergeSaved, saveDraft, type Draft, type Drafts } from './answerDrafts';
import { isClosed } from './askClosed';
import {
  draftOfAnswer, isBlankNote, noteLeft, onceLeft, outdatedDraft, reboundTo, saysNothing, withAnswer, withChoice, withComment,
  withoutConfirmations, writtenHere, type Binding,
} from './draftAnswer';
import type { ListKind } from './listModel';

/** Why an answer of a row was not sent, or could not be taken back. */
export type RowNote =
  | { kind: 'changed' | 'pressedChanged' | 'pressAgain' | 'elsewhere' | 'alreadySent' | 'unreachable' | 'cancelFailed' | 'openToAnswer' }
  | { kind: 'refused'; reason: string };

export interface Announcement {
  seq: number;
  key: 'sent' | 'sentPartly' | 'cancelled' | 'notCancelled' | 'returned' | 'elsewhere' | 'pressedChanged' | 'pressAgain'
    | 'picked' | 'unpicked' | 'openToAnswer' | 'recommended';
  count: number;
  failed?: number;
  /** The label of the choice told of. */
  name?: string;
}

/** One item as last read for its detail. Every view of it shows this, so that what is opened is what is on screen. */
export interface DetailEntry {
  /** The last content that was there to answer; null when there never was one. */
  read: DetailRead | null;
  /** Counts the changes of the content. */
  version: number;
  /** The content, field by field, to tell what changed. */
  fields: Record<string, string>;
  /** The fields that changed since it was last opened or answered on; null: nothing did. */
  changed: string[] | null;
  /** It waits for nothing any more. */
  closed: boolean;
  /** What the hub said had become of it when it was last read closed, where its detail says that (an action's). */
  closedState?: string;
}

export interface ActionState {
  list: WaitingRead | null;
  error: string | null;
  drafts: Drafts;
  /** Held, being sent and returned answers by item: the list's, under what a later reply has said. */
  held: Record<string, Held>;
  notes: Record<string, RowNote>;
  /** The ID each answer that waits its turn, or has been sent and not replied to, goes under. */
  sending: Record<string, string>;
  /** Items whose held answer is being taken back or put away. */
  acting: Record<string, true>;
  /** How an item that is no longer listed was left. */
  outcomes: Record<string, 'sent' | 'elsewhere'>;
  /** Chosen answers that were dropped because somebody else answered, not yet told. */
  elsewhere: number;
  details: Record<string, DetailEntry>;
  /** Why the last read of a detail failed. */
  detailErrors: Record<string, string>;
  /** The `version` of the detail that was opened. Not saved: after a reload it is opened again. */
  opened: Record<string, number>;
  /** What had been written for an item when it was closed, to be copied. */
  left: Record<string, Draft>;
  saveFailed: boolean;
  announcement: Announcement | null;
  /**
   * An item another screen asked the list of a thread to open, kept until it is listed or a read made for it (`read`) has
   * not found it. Not saved.
   */
  openRequest: { key: string; threadId: number; read: number; /** Of the list of one kind inside a thread. */ list?: ListKind } | null;
  /** The one of the lists on screen that says what happened, so that it is said once. */
  announcer: number | null;
  /** The number of the read `list` came from. */
  listSeq: number;
}

interface Override {
  held: Held | null;
  /** The number of the first read that knows what the reply said. */
  seq: number;
}

function effectiveHeld(list: WaitingRead | null, overrides: Record<string, Override>): Record<string, Held> {
  const held: Record<string, Held> = {};
  for (const row of list?.held ?? []) held[itemKey(row)] = withDeadline(row, list!.receivedAt);
  for (const [key, override] of Object.entries(overrides)) {
    if (override.held) held[key] = override.held;
    else delete held[key];
  }
  return held;
}

function without<T>(record: Record<string, T>, key: string): Record<string, T> {
  if (!(key in record)) return record;
  const { [key]: _removed, ...rest } = record;
  return rest;
}

/** A failure said of an answer is old once the answer has gone on: it came back, or (for a failed undo) is being sent. */
function withoutOldNotes(notes: Record<string, RowNote>, before: Record<string, Held>, after: Record<string, Held>): Record<string, RowNote> {
  return Object.entries(after).reduce((kept, [key, { id, state }]) => {
    if (before[key]?.id === id && before[key].state === state) return kept;
    return state === 'returned' || (state === 'sending' && kept[key]?.kind === 'cancelFailed') ? without(kept, key) : kept;
  }, notes);
}

/** An undo whose reply was lost had been done after all: nothing is held, and the item still waits. */
function withoutUndoneFailures(notes: Record<string, RowNote>, list: WaitingRead, held: Record<string, Held>): Record<string, RowNote> {
  return list.items.map(itemKey).reduce((kept, key) => (kept[key]?.kind === 'cancelFailed' && !held[key] ? without(kept, key) : kept), notes);
}

export function createActionStore(storage: () => Pick<Storage, 'getItem' | 'setItem'>) {
  let state: ActionState = {
    list: null, error: null, drafts: loadDraftsOnOpen(storage, saysNothing), held: {}, notes: {}, sending: {}, acting: {}, outcomes: {},
    elsewhere: 0, details: {}, detailErrors: {}, opened: {}, left: {}, saveFailed: false, announcement: null, openRequest: null, listSeq: 0, announcer: null,
  };
  /** The reads of each detail are numbered, so that an older answer does not take the place of a newer one. */
  const detailReads: Record<string, { asked: number; taken: number }> = {};
  let overrides: Record<string, Override> = {};
  let reread: () => number = () => 0;
  const sentAt = new Map<string, number>();
  const listeners = new Set<() => void>();
  const announcers: number[] = [];
  let announcersMade = 0;
  /** Closes the item the list on screen shows over itself. */
  let closeShown: (() => void) | null = null;
  /** The browser did not take a write: what it has is behind what is here. */
  let unsaved = false;
  /** Items with a draft that left the list and were asked about. */
  const asked = new Set<string>();

  const update = (change: Partial<ActionState>) => {
    state = { ...state, ...change };
    for (const listener of listeners) listener();
  };

  const setDraft = (key: string, draft: Draft | null) => {
    const saved = saveDraft(storage, key, draft);
    unsaved ||= !saved;
    update({
      drafts: draft ? { ...state.drafts, [key]: draft } : without(state.drafts, key),
      ...(!saved && { saveFailed: true }),
    });
  };

  /** The draft as it is now, whichever tab of the browser wrote it last. */
  const kept = (key: string): Draft | undefined => (unsaved ? state.drafts[key] : loadDrafts(storage)[key]);

  /** Every change to a draft goes over what is kept now, so that what another tab wrote is carried along. */
  const editDraft = (key: string, edit: (current: Draft | undefined) => Draft | null) => setDraft(key, edit(kept(key)));

  /** The change for the answer sent under `holdId`, and none where the draft has become another since. */
  const editSent = (key: string, holdId: string | null, edit: (current: Draft) => Draft | null) => (
    editDraft(key, (current) => (current && current.holdId === holdId ? edit(current) : current ?? null))
  );

  const announce = (key: Announcement['key'], count: number, failed?: number, name?: string) => {
    update({ announcement: { seq: (state.announcement?.seq ?? 0) + 1, key, count, failed, name } });
  };

  const setNote = (key: string, note: RowNote | null) => {
    update({ notes: note ? { ...state.notes, [key]: note } : without(state.notes, key) });
  };

  const returnedOf = (key: string): Held | undefined => (state.held[key]?.state === 'returned' ? state.held[key] : undefined);

  const tellElsewhere = (count: number) => {
    if (count === 0) return;
    update({ elsewhere: state.elsewhere + count });
    announce('elsewhere', count);
  };

  /** Drops the draft of an item that is closed; 1 where somebody else answered it. */
  const close = (key: string): number => {
    const draft = state.drafts[key];
    if (!draft) return 0;
    update({ outcomes: { ...state.outcomes, [key]: draft.accepted ? 'sent' : 'elsewhere' }, left: { ...state.left, [key]: draft } });
    setDraft(key, null);
    return draft.accepted || isBlankNote(draft) ? 0 : 1;
  };

  /** Asked once for each time the item leaves the list: archived, it is not listed and still waits. */
  const askWhetherClosed = async (key: string): Promise<number> => {
    if (asked.has(key)) return 0;
    asked.add(key);
    try {
      if (!await isClosed(key) || state.list?.items.some((item) => itemKey(item) === key)) return 0;
      return close(key);
    } catch {
      asked.delete(key); // Not answered: asked again after the next read.
      return 0;
    }
  };

  /** Brings the chosen answers up to what a list says. */
  const reconcile = (list: WaitingRead, held: Record<string, Held>) => {
    const listed = new Set(list.items.map(itemKey));
    // A list that is cut cannot tell that something is gone.
    const complete = list.total <= list.items.length;
    const gone: Promise<number>[] = [];
    for (const [key, draft] of Object.entries(state.drafts)) {
      const answer = held[key];
      if (listed.has(key)) asked.delete(key);
      if (answer && answer.id === draft.holdId) {
        const returned = answer.state === 'returned';
        if (!draft.accepted || draft.returned !== returned) editSent(key, answer.id, (current) => ({ ...current, accepted: true, returned }));
        // The reply was lost, and the hub has the answer after all.
        if (state.notes[key]?.kind === 'unreachable') update({ notes: without(state.notes, key) });
      } else if (!answer && draft.returned) {
        // Put away in another place.
        editSent(key, draft.holdId, noteLeft);
      } else if (listed.has(key)) {
        // Taken, and neither waiting nor returned any more while the item still is: it was taken back elsewhere.
        if (draft.accepted && !answer) editSent(key, draft.holdId, (current) => ({ ...current, holdId: null, accepted: false }));
      } else if (!answer && complete && !list.unavailable.some((source) => key.startsWith(`${source}:`))) {
        if (isBlankNote(draft)) close(key);
        else gone.push(askWhetherClosed(key));
      }
    }
    // Told once for all that are asked about together.
    void Promise.all(gone).then((counts) => tellElsewhere(counts.reduce((sum, count) => sum + count, 0)));
  };

  /** What is written on from: what is kept, else the answer that came back where this browser kept none of it. */
  const writtenOn = (current: Draft | undefined, item: WaitingItem, returned: Held | undefined): Draft | undefined => (
    current ?? (returned && draftOfAnswer(item, returned.rev, returned.answer!)) ?? undefined
  );

  const isOpened = (key: string, rev: string): boolean => {
    const entry = state.details[key];
    return entry !== undefined && !entry.closed && state.opened[key] === entry.version && entry.read!.item.rev === rev;
  };

  /** A new look at what is asked: what changed has been answered to. */
  const seen = (key: string) => {
    const entry = state.details[key];
    if (entry?.changed) update({ details: { ...state.details, [key]: { ...entry, changed: null } } });
  };

  /** The answer of an item was written or chosen: nothing is kept from being sent by what was said of the one before. */
  const rewrite = (key: string, edit: (current: Draft | undefined) => Draft | null) => {
    setNote(key, null);
    seen(key);
    editDraft(key, edit);
  };

  /** What `read` of a detail gave; null: there is no such thing any more. */
  const setDetail = (
    key: string, seq: number, read: DetailRead | null, fields: Record<string, string>, realign?: (draft: Draft) => Draft,
  ) => {
    const counted = detailReads[key];
    if (seq < counted.taken) return;
    counted.taken = seq;
    const detailErrors = without(state.detailErrors, key);
    const known = state.details[key];
    if (!read || !read.item.open) {
      const entry = known ?? { read, version: 0, fields, changed: null };
      const closedState = (read?.detail as { state?: string } | undefined)?.state;
      update({ detailErrors, opened: without(state.opened, key), details: { ...state.details, [key]: { ...entry, closed: true, closedState } } });
      return;
    }
    const names = known ? [...new Set([...Object.keys(known.fields), ...Object.keys(fields)])].filter((name) => known.fields[name] !== fields[name]) : [];
    const changed = known !== undefined && (known.closed || names.length > 0 || known.read!.item.rev !== read.item.rev);
    const version = (known?.version ?? 0) + (changed ? 1 : 0);
    update({
      detailErrors,
      ...(changed && { opened: without(state.opened, key) }),
      details: { ...state.details, [key]: { read, version, fields, closed: false, changed: changed ? names : known?.changed ?? null } },
    });
    // What is on its way was answered already; taken back, its boxes are to be ticked anew all the same.
    const onItsWay = state.sending[key] !== undefined || (state.held[key] !== undefined && state.held[key].state !== 'returned');
    // Confirmations hold for what was read: after a reload there is no telling what that was.
    const unread = !known || changed;
    const current = kept(key);
    if (!current) return;
    let next = current;
    if (onItsWay) next = unread ? withoutConfirmations(current) : current;
    // Answers to questions follow their questions at every read, also one that was not looked at while the answer was on its way.
    else if (realign) next = realign(current);
    else if (unread) next = outdatedDraft(current, changed);
    if (next !== current) setDraft(key, next);
  };

  return {
    getState: () => state,
    isOpened,
    beginDetailRead: (key: string): number => {
      detailReads[key] ??= { asked: 0, taken: 0 };
      return ++detailReads[key].asked;
    },
    setDetail,
    setDetailError: (key: string, seq: number, reason: string) => {
      if (seq < detailReads[key].taken) return;
      detailReads[key].taken = seq;
      update({ detailErrors: { ...state.detailErrors, [key]: reason } });
    },
    /** The content of this version of the detail has been read by a person. */
    markOpened: (key: string) => {
      const entry = state.details[key];
      if (!entry || entry.closed) return;
      update({ opened: { ...state.opened, [key]: entry.version } });
      seen(key);
    },
    /** Writes the answer on the item as the detail shows it; null takes it away. */
    writeAnswer: (item: WaitingItem, answer: Answer | null, binding?: Binding) => {
      const key = itemKey(item);
      const returned = returnedOf(key);
      rewrite(key, (current) => withAnswer(writtenOn(current, item, returned), item, answer, returned?.id, binding));
    },
    subscribe: (listener: () => void) => {
      listeners.add(listener);
      return () => { listeners.delete(listener); };
    },
    setDraft,
    announce,
    requestOpen: (item: { source: string; id: string }, threadId: number, list?: ListKind) => {
      // The list may not know of it yet.
      update({ openRequest: { key: itemKey({ source: item.source, itemId: item.id }), threadId, list, read: reread() } });
    },
    takeOpenRequest: () => update({ openRequest: null }),
    /** A list on screen: the one that has been there longest says what happened. */
    joinAnnouncers: (): { id: number; leave: () => void } => {
      const id = ++announcersMade;
      announcers.push(id);
      update({ announcer: announcers[0] });
      return {
        id,
        leave: () => {
          announcers.splice(announcers.indexOf(id), 1);
          update({ announcer: announcers[0] ?? null });
        },
      };
    },
    /** Says how the item a list shows over itself is closed, for what is outside the list; returns what takes that back. */
    setCover: (close: () => void) => {
      closeShown = close;
      return () => { if (closeShown === close) closeShown = null; };
    },
    /** False where no list shows an item over itself. */
    closeCover: (): boolean => {
      if (!closeShown) return false;
      closeShown();
      return true;
    },

    editDraft,
    editSent,
    kept,
    /** Shows what is kept in place of what is here, without writing. */
    adopt: (key: string) => {
      const draft = kept(key);
      update({ drafts: draft ? { ...state.drafts, [key]: draft } : without(state.drafts, key) });
    },
    /**
     * Another tab of the browser wrote. The row being written in keeps what is in its field, and one that is being sent keeps
     * what it was sent with.
     */
    reload: (writing: string | undefined) => {
      if (unsaved) return;
      update({ drafts: mergeSaved(state.drafts, loadDrafts(storage), (key) => key === writing || key in state.sending) });
    },

    /** Chooses on the item as the row shows it; `choiceId` null takes the choice away. */
    choose: (item: WaitingItem, choiceId: string | null) => {
      const key = itemKey(item);
      const choice = item.choices.find((candidate) => candidate.id === choiceId) ?? null;
      const returned = returnedOf(key);
      rewrite(key, (current) => withChoice(writtenOn(current, item, returned), item, choice, returned?.id));
    },

    writeComment: (item: WaitingItem, text: string) => {
      const key = itemKey(item);
      const [returned, here] = [returnedOf(key), state.drafts[key]];
      editDraft(key, (current) => withComment(writtenOn(writtenHere(here, current), item, returned), item, text));
    },

    /** The note's field was left. */
    leaveComment: (item: WaitingItem) => {
      const key = itemKey(item);
      const draft = state.drafts[key];
      if (draft && isBlankNote(draft)) {
        const returned = returnedOf(key) !== undefined;
        editDraft(key, (current) => (current ? onceLeft(current, returned) : null));
      }
    },

    /** Ties the note to what the item says now. */
    rebindComment: (item: WaitingItem) => {
      editDraft(itemKey(item), (current) => (current ? reboundTo(current, item.rev) : null));
    },

    /** A reader takes over: its reads are numbered from the start. */
    attach: (read: () => number) => {
      reread = read;
      overrides = {};
    },
    reread: () => reread(),

    setRead: (list: WaitingRead | null, dataSeq: number, error: string | null) => {
      if (!list || list === state.list) {
        update({ error });
        return;
      }
      overrides = Object.fromEntries(Object.entries(overrides).filter(([, override]) => override.seq > dataSeq));
      const held = effectiveHeld(list, overrides);
      const returned = Object.entries(held).filter(([key, answer]) => (
        answer.state === 'returned' && state.held[key]?.id === answer.id && state.held[key].state !== 'returned'
      ));
      const came = returned.length;
      // What came back because the content changed has to be opened again, whether or not its `rev` tells the change.
      const opened = returned.filter(([, answer]) => answer.reasonCode === 'changed').reduce((kept, [key]) => without(kept, key), state.opened);
      // The list and the number of its read together: one is never seen without the other.
      update({ list, listSeq: dataSeq, error, held, opened, notes: withoutUndoneFailures(withoutOldNotes(state.notes, state.held, held), list, held) });
      if (came > 0) announce('returned', came);
      reconcile(list, held);
    },

    /** What a reply said of the answer of an item (null: none waits any more). A new read is asked for. */
    setHeld: (key: string, answer: HeldAnswer | null) => {
      overrides = { ...overrides, [key]: { held: answer && withDeadline(answer, performance.now()), seq: reread() } };
      const held = effectiveHeld(state.list, overrides);
      update({ held, notes: withoutOldNotes(state.notes, state.held, held) });
    },

    /** The hub told that a held answer changed. */
    heldChanged: (id: string, answerState: HeldAnswer['state']) => {
      const key = Object.keys(state.drafts).find((candidate) => state.drafts[candidate].holdId === id);
      if (!key) return;
      if (answerState === 'cancelled') editSent(key, id, (current) => ({ ...current, holdId: null, accepted: false }));
      // Given: nothing of it is left to keep.
      if (answerState === 'sent') {
        update({ outcomes: { ...state.outcomes, [key]: 'sent' } });
        editSent(key, id, () => null);
      }
    },

    setNote,
    setSending: (key: string, id: string | null) => {
      if (id) sentAt.set(id, performance.now());
      update({ sending: id ? { ...state.sending, [key]: id } : without(state.sending, key) });
    },
    /** When each answer sent from here was sent off, by its ID. */
    sentAt: sentAt as ReadonlyMap<string, number>,
    setActing: (key: string, on: boolean) => update({ acting: on ? { ...state.acting, [key]: true } : without(state.acting, key) }),
    /** The requests that send an answer, by its ID, and the IDs that were taken back: a late reply must not undo that. */
    inflight: new Map<string, Promise<unknown>>(),
    takenBack: new Set<string>(),
    /** IDs made here that no request has gone out with: the hub cannot have them. */
    neverSent: new Set<string>(),
    dismissElsewhere: () => update({ elsewhere: 0 }),
    dismissSaveFailed: () => update({ saveFailed: false }),
  };
}

export type ActionStore = ReturnType<typeof createActionStore>;
