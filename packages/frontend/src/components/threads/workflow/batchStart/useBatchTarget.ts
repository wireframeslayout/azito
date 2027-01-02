import { useCallback, useEffect, useRef, useState } from 'react';
import type { BatchCandidate, WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';
import { callApiWithStatus } from '../../../../api/contractClient';
import { useLoaded } from '../../../../hooks/useLoaded';
import { useThreadNotices } from '../useThreadNotices';
import { loadBatchDraft, saveBatchDraft } from './batchDraft';
import {
  change, choosable, firstSeen, isTextUnseen, leaveOut, REQUEST_MAX, requestOf, select, takePrevious, textsOf,
  type BatchSelection, type PreviousChoice, type PreviousItem,
} from './batchModel';

type BatchPreview = NonNullable<WorkflowRunPreview['batch']>;
export type BatchItemView = BatchPreview['items'][number];

/** Whether the sub-thread's outside text is part of what would run: of a carried one, nothing is run. */
export const isToBeRead = ({ external, resume }: BatchItemView): boolean => external !== null && resume?.verdict !== 'carry';

/** What a person has to have read of a sub-thread that someone outside wrote: its text, and what is sent for it. */
export const outsideKey = ({ external, request }: BatchItemView): string | null => (
  external ? JSON.stringify([external, request]) : null
);

interface BatchNotice {
  /** `left`: taken out, and with it the waiting of `others` for it. `gone`: sub-threads that are no longer there. */
  kind: 'left' | 'gone';
  threadId: number;
  others: number[];
  /** With `gone`: those that waited for one of them. */
  unlinked?: number[];
}

/**
 * The sub-threads chosen for a batch of the thread. `active`: the chosen workflow takes many; nothing is read otherwise.
 * `seed`: those of the run that is gone on from, chosen at once, also while no preview can be read.
 */
export function useBatchTarget(threadId: number, active: boolean, seed?: ReadonlyArray<Pick<PreviousItem, 'threadId' | 'after'>>) {
  const [selection, setSelection] = useState<BatchSelection>(() => loadBatchDraft(threadId));
  const update = useCallback((next: (held: BatchSelection) => BatchSelection) => setSelection((held) => next(held)), []);
  useEffect(() => saveBatchDraft(threadId, selection), [threadId, selection]);

  const loaded = useLoaded<{ items: BatchCandidate[] } | false>(active ? `candidates:${threadId}` : '', () => (active
    ? callApiWithStatus('GET /api/threads/:id/batch-candidates', { params: { id: String(threadId) } })
    : Promise.resolve({ status: 200, body: false })));
  const candidates = loaded.data ? loaded.data.items : null;
  const { refresh } = loaded;
  useThreadNotices((id) => active && (id === threadId || (candidates?.some((item) => item.threadId === id) ?? false)), refresh);

  const seeded = useRef(false);
  useEffect(() => {
    if (!seed || !candidates || seeded.current) return;
    seeded.current = true;
    const known = new Set(candidates.map((item) => item.threadId));
    update((held) => takePrevious(held, seed, choosable(candidates)));
    // One that was deleted since is in nothing that could be chosen: said here, or it would go without a word.
    const gone = seed.filter((item) => !known.has(item.threadId)).map((item) => item.threadId);
    if (gone.length === 0) return;
    const unlinked = seed.filter((item) => known.has(item.threadId) && item.after.some((id) => gone.includes(id))).map((item) => item.threadId);
    setNotice({ kind: 'gone', threadId: gone[0], others: gone.slice(1), unlinked });
  }, [seed, candidates, update]);

  const [previous, setPrevious] = useState<PreviousItem[]>([]);
  const [notice, setNotice] = useState<BatchNotice | null>(null);
  /** Added and not yet among the candidates: chosen once they are. */
  const [adding, setAdding] = useState<number[]>([]);
  /** Those an added issue already had a sub-thread for. */
  const [reused, setReused] = useState<ReadonlySet<number>>(new Set());
  /** By sub-thread, what was said to have been read, as it was. */
  const [read, setRead] = useState<ReadonlyMap<number, string>>(new Map());

  /** Counts the times the description of a sub-thread was seen to have been changed: what was read of it is to be read again. */
  const [rewritten, setRewritten] = useState(0);
  const descriptions = useRef(new Map<number, string | null>());
  useEffect(() => {
    if (!candidates) return;
    const held = descriptions.current;
    const changed = candidates.some((item) => held.has(item.threadId) && held.get(item.threadId) !== item.description);
    descriptions.current = new Map(candidates.map((item) => [item.threadId, item.description]));
    if (changed) setRewritten((count) => count + 1);
  }, [candidates]);

  useEffect(() => {
    if (!candidates) return;
    const known = new Set(candidates.map((item) => item.threadId));
    const arrived = adding.filter((id) => known.has(id));
    if (arrived.length > 0) {
      update((held) => arrived.reduce(select, held));
      setAdding((ids) => ids.filter((id) => !known.has(id)));
    }
    const gone = selection.items.filter((item) => !known.has(item.threadId)).map((item) => item.threadId);
    if (gone.length === 0) return;
    update((held) => gone.reduce((next, id) => leaveOut(next, id).selection, held));
    const unlinked = selection.items.filter((item) => known.has(item.threadId) && item.after.some((id) => gone.includes(id))).map((item) => item.threadId);
    setNotice({ kind: 'gone', threadId: gone[0], others: gone.slice(1), unlinked });
  }, [candidates, adding, selection, update]);

  // What each request comes from is seen when it is first on the screen.
  useEffect(() => {
    if (!candidates) return;
    const fresh = selection.items.flatMap((item) => {
      const seen = firstSeen(item, textsOf(item.threadId, previous, candidates));
      return seen ? [{ id: item.threadId, seen }] : [];
    });
    if (fresh.length > 0) update((held) => fresh.reduce((next, { id, seen }) => change(next, id, { seen }), held));
  }, [candidates, previous, selection, update]);

  /** Takes what a preview of what is chosen says of the batch before. */
  const follow = useCallback((batch: BatchPreview) => {
    setPrevious((held) => (JSON.stringify(held) === JSON.stringify(batch.previous) ? held : batch.previous));
    update((held) => {
      let next = takePrevious(held, batch.previous, choosable(candidates ?? []));
      // A choice the sub-thread no longer offers cannot be taken back on the screen: it is dropped.
      for (const view of batch.items) {
        const chosen = next.items.find((item) => item.threadId === view.threadId)?.previous;
        if (chosen && view.resume && !view.resume.choices.includes(chosen)) next = change(next, view.threadId, { previous: undefined });
      }
      return next;
    });
    // A text that changed has not been read, also should it change back.
    setRead((held) => {
      const next = new Map(held);
      for (const view of batch.items) {
        if (next.has(view.threadId) && next.get(view.threadId) !== outsideKey(view)) next.delete(view.threadId);
      }
      return next.size === held.size ? held : next;
    });
  }, [candidates, update]);

  const textOf = (id: number) => {
    const item = selection.items.find((each) => each.threadId === id);
    return requestOf(item ?? { threadId: id, request: null, after: [] }, previous, candidates ?? []);
  };
  const tooLong = selection.items.some((item) => textOf(item.threadId).trim().length > REQUEST_MAX);
  const body: Pick<WorkflowRunRequest, 'items' | 'maxParallel'> | null = !candidates || tooLong ? null : {
    items: selection.items.map(({ threadId: id, after, previous: choice }) => ({
      threadId: id, request: textOf(id).trim(), after, ...(choice && { previous: choice }),
    })),
    ...(selection.maxParallel !== null && { maxParallel: selection.maxParallel }),
  };

  /** The sub-threads whose request was changed elsewhere and has not been looked at. */
  const unseenTexts = new Set(!candidates ? [] : selection.items
    .filter((item) => isTextUnseen(item, textsOf(item.threadId, previous, candidates))).map((item) => item.threadId));

  const seeText = (id: number) => update((held) => change(held, id, { seen: textsOf(id, previous, candidates!) }));

  return {
    selection,
    rewritten,
    previous,
    unseenTexts,
    seeText,
    candidates,
    error: loaded.error,
    retry: () => { refresh(); },
    body,
    tooLong,
    textOf,
    notice,
    follow,
    read,
    setRead: (view: BatchItemView, checked: boolean) => {
      setRead((held) => {
        const next = new Map(held);
        if (checked) next.set(view.threadId, outsideKey(view)!);
        else next.delete(view.threadId);
        return next;
      });
      // Having read all of it, where it is what would be sent now, is having seen its change.
      if (checked && textOf(view.threadId).trim() === view.request) seeText(view.threadId);
    },
    toggle: (id: number, chosen: boolean) => {
      if (chosen) {
        setNotice(null);
        update((held) => select(held, id));
        return;
      }
      const { unlinked } = leaveOut(selection, id);
      update((held) => leaveOut(held, id).selection);
      setNotice(unlinked.length > 0 ? { kind: 'left', threadId: id, others: unlinked } : null);
    },
    reused,
    add: (id: number, wasThere = false) => {
      setAdding((held) => [...held, id]);
      if (wasThere) setReused((held) => new Set(held).add(id));
      refresh();
    },
    setRequest: (id: number, request: string) => update((held) => change(held, id, { request })),
    setAfter: (id: number, after: number[]) => update((held) => change(held, id, { after })),
    setPrevious: (id: number, choice: PreviousChoice | undefined) => update((held) => change(held, id, { previous: choice })),
    setMaxParallel: (maxParallel: number) => update((held) => ({ ...held, maxParallel })),
  };
}

export type BatchTarget = ReturnType<typeof useBatchTarget>;
