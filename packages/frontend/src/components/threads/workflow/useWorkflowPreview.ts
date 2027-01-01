import { useEffect, useRef, useState } from 'react';
import type { WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { useLoaded } from '../../../hooks/useLoaded';
import type { SessionRefusal } from '../../chat/sessionErrors';
import { useThreadNotices } from './useThreadNotices';

/** A preview runs git: the words of the request are waited for. */
export const TYPING_PAUSE_MS = 800;

export interface WorkflowPreview {
  /** The last one read; it may be of choices made before. */
  preview: WorkflowRunPreview | null;
  /** It is of what is chosen now, so that what is shown is what a start would send. */
  current: boolean;
  error: SessionRefusal | null;
  refresh: () => void;
  /** Takes the preview a refused start came back with, if what was sent is what is chosen. */
  replace: (sent: WorkflowRunRequest, preview: WorkflowRunPreview) => void;
}

/**
 * What is asked for at once when it changes. A list of sub-threads is not: each preview reads git for every one of them, so
 * what is chosen or written of them is waited for, as the request is.
 */
const withoutTyped = ({ request: _request, items: _items, ...rest }: WorkflowRunRequest): string => JSON.stringify(rest);

/**
 * `body` null: not enough is chosen to ask. `rewritten` is raised when a text the hub reads by itself was changed: the
 * same body then has another preview.
 */
export function useWorkflowPreview(threadId: number, body: WorkflowRunRequest | null, rewritten = 0): WorkflowPreview {
  /** The read under way, which what is asked next takes the place of. */
  const reading = useRef<{ key: string; controller: AbortController } | null>(null);
  const key = body ? JSON.stringify(body) : '';
  const [asked, setAsked] = useState(key);
  const chosen = body ? withoutTyped(body) : '';
  const askedChoice = useRef(chosen);
  useEffect(() => {
    const ask = () => {
      askedChoice.current = chosen;
      setAsked(key);
    };
    if (askedChoice.current !== chosen) {
      ask();
      return;
    }
    const timer = setTimeout(ask, TYPING_PAUSE_MS);
    return () => clearTimeout(timer);
  }, [key, chosen]);

  const loaded = useLoaded<WorkflowRunPreview | false>(asked, () => {
    if (reading.current && reading.current.key !== asked) reading.current.controller.abort();
    if (asked === '') return Promise.resolve({ status: 200, body: false });
    const controller = new AbortController();
    reading.current = { key: asked, controller };
    return callApiWithStatus('POST /api/threads/:id/workflow-runs/preview',
      { params: { id: String(threadId) }, body: JSON.parse(asked) as WorkflowRunRequest }, { signal: controller.signal });
  });
  const { data, dataSeq, refresh } = loaded;
  useEffect(() => {
    if (rewritten > 0) refresh();
  }, [rewritten, refresh]);

  const [given, setGiven] = useState<{ key: string; seq: number; preview: WorkflowRunPreview } | null>(null);
  const replaced = given && given.key === asked && dataSeq <= given.seq ? given.preview : null;
  const read = replaced ?? (data || null);
  const [last, setLast] = useState<WorkflowRunPreview | null>(null);
  if (read && read !== last) setLast(read);
  // Also asked by an answer that comes late, to a screen drawn since.
  const now = useRef({ asked, dataSeq });
  now.current = { asked, dataSeq };

  const listed = body?.items;
  useThreadNotices((id) => id === threadId || (listed?.some((item) => item.threadId === id) ?? false), refresh);

  return {
    preview: body ? read ?? last : null,
    current: asked === key && read !== null && !loaded.error,
    error: asked === key && key !== '' ? loaded.error : null,
    refresh: () => { refresh(); },
    replace: (sent, preview) => {
      const { asked: key, dataSeq: seq } = now.current;
      if (JSON.stringify(sent) === key) setGiven({ key, seq, preview });
    },
  };
}
