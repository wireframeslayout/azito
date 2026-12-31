import { useCallback, useEffect, useRef, useState } from 'react';
import type { WorkflowRunPreview, WorkflowRunRequest } from '@azito/contract';
import { callApiWithStatus } from '../../../api/contractClient';
import { useLoaded } from '../../../hooks/useLoaded';
import { useNotificationChannel } from '../../../hooks/useNotificationChannel';
import type { SessionRefusal } from '../../chat/sessionErrors';

/** A preview runs git: the words of the request are waited for. */
export const TYPING_PAUSE_MS = 800;
/** The least time between two reads that notices ask for. */
const NOTICE_GAP_MS = 1_000;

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

const withoutRequest = ({ request: _request, ...rest }: WorkflowRunRequest): string => JSON.stringify(rest);

/** `body` null: not enough is chosen to ask. */
export function useWorkflowPreview(threadId: number, body: WorkflowRunRequest | null): WorkflowPreview {
  const key = body ? JSON.stringify(body) : '';
  const [asked, setAsked] = useState(key);
  const chosen = body ? withoutRequest(body) : '';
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

  const loaded = useLoaded<WorkflowRunPreview | false>(asked, () => (asked === ''
    ? Promise.resolve({ status: 200, body: false })
    : callApiWithStatus('POST /api/threads/:id/workflow-runs/preview', { params: { id: String(threadId) }, body: JSON.parse(asked) as WorkflowRunRequest })));
  const { data, dataSeq, refresh } = loaded;

  const [given, setGiven] = useState<{ key: string; seq: number; preview: WorkflowRunPreview } | null>(null);
  const replaced = given && given.key === asked && dataSeq <= given.seq ? given.preview : null;
  const read = replaced ?? (data || null);
  const [last, setLast] = useState<WorkflowRunPreview | null>(null);
  if (read && read !== last) setLast(read);
  // Also asked by an answer that comes late, to a screen drawn since.
  const now = useRef({ asked, dataSeq });
  now.current = { asked, dataSeq };

  const timer = useRef<ReturnType<typeof setTimeout> | undefined>(undefined);
  useEffect(() => () => clearTimeout(timer.current), []);
  // Not put off by further notices: the last one is always followed by a read.
  const soon = useCallback(() => {
    timer.current ??= setTimeout(() => {
      timer.current = undefined;
      refresh();
    }, NOTICE_GAP_MS);
  }, [refresh]);
  useNotificationChannel({
    onThreadUpdated: (id) => { if (id === threadId) soon(); },
    onTaskStatus: ({ taskId }) => { if (taskId === threadId) soon(); },
    onConnected: soon,
  });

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
