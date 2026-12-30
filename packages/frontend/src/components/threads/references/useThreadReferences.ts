import type { AddReferenceBody, ThreadReference, UpdateReferenceBody } from '@azito/contract';
import { useState } from 'react';
import { callApiWithStatus } from '../../../api/contractClient';
import type { ActivityHost } from '../activity/threadActivityContext';
import { useActivityNotices, useSectionRead } from '../activity/useThreadActivity';
import { errorCodeOf, type ReferenceErrorCode } from './referenceErrors';

/** What this screen wrote, until a read that began after it has come: an older answer does not take it back. */
type Written = Record<number, { row: ThreadReference | null; seq: number }>;

function overlay(list: ThreadReference[], written: Written, dataSeq: number): ThreadReference[] {
  const pending = new Map(Object.entries(written).filter(([, entry]) => entry.seq > dataSeq).map(([id, entry]) => [Number(id), entry.row]));
  const kept = list.flatMap((reference) => {
    const row = pending.has(reference.id) ? pending.get(reference.id)! : reference;
    pending.delete(reference.id);
    return row ? [row] : [];
  });
  const added = [...pending.values()].filter((row) => row !== null);
  // Numbered in the order they were added.
  return added.length === 0 ? kept : [...kept, ...added].sort((a, b) => a.id - b.id);
}

export function useThreadReferences(host: ActivityHost, isVisible: boolean) {
  const id = String(host.threadId);
  const read = useSectionRead<ThreadReference[]>(id, isVisible,
    () => callApiWithStatus('GET /api/threads/:id/references', { params: { id } }), { poll: true });
  useActivityNotices(host, ['references'], read.request);
  const [written, setWritten] = useState<Written>({});
  /** Taken out here: the row goes at once, also while the list is held still. */
  const [removed, setRemoved] = useState<ReadonlySet<number>>(() => new Set());

  const write = (referenceId: number, row: ThreadReference | null) => {
    const seq = read.refresh();
    setWritten((current) => ({ ...current, [referenceId]: { row, seq } }));
  };
  const refused = (code: ReferenceErrorCode): ReferenceErrorCode => {
    if (code === 'thread_archived') host.detail.refresh();
    if (code === 'automatic_reference' || code === 'reference_not_found') read.refresh();
    return code;
  };

  const add = async (body: AddReferenceBody): Promise<{ reference: ThreadReference; created: boolean } | { code: ReferenceErrorCode }> => {
    try {
      const result = await callApiWithStatus('POST /api/threads/:id/references', { params: { id }, body });
      if (result.status !== 200 && result.status !== 201) return { code: refused(errorCodeOf(result.status, result.body)) };
      const made = result.body as { reference: ThreadReference; created: boolean };
      write(made.reference.id, made.reference);
      return made;
    } catch {
      // It may have reached the hub: read again, so that it is seen if it did.
      read.refresh();
      return { code: 'network' };
    }
  };

  const update = async (referenceId: number, body: UpdateReferenceBody): Promise<ReferenceErrorCode | null> => {
    try {
      const params = { id, referenceId: String(referenceId) };
      const result = await callApiWithStatus('PATCH /api/threads/:id/references/:referenceId', { params, body });
      if (result.status !== 200) return refused(errorCodeOf(result.status, result.body));
      write(referenceId, result.body as ThreadReference);
      return null;
    } catch {
      read.refresh();
      return 'network';
    }
  };

  const remove = async (referenceId: number): Promise<ReferenceErrorCode | null> => {
    try {
      const params = { id, referenceId: String(referenceId) };
      const result = await callApiWithStatus('DELETE /api/threads/:id/references/:referenceId', { params });
      // One that is not there any more is as good as removed.
      if (result.status !== 200 && errorCodeOf(result.status, result.body) !== 'reference_not_found') {
        return refused(errorCodeOf(result.status, result.body));
      }
      write(referenceId, null);
      setRemoved((current) => new Set(current).add(referenceId));
      return null;
    } catch {
      read.refresh();
      return 'network';
    }
  };

  return {
    references: read.data && overlay(read.data, written, read.dataSeq),
    error: read.error,
    refresh: read.refresh,
    removed,
    add,
    update,
    remove,
  };
}

export type ThreadReferences = ReturnType<typeof useThreadReferences>;
