import { useMemo, useRef, useState } from 'react';
import { readSessionTranscript } from '../transcript/readTranscript';
import { useTranscriptFeed, type TranscriptSource } from '../transcript/useTranscriptFeed';
import type { TranscriptLogHandle } from '../transcript/TranscriptLog';

const noop = () => {};

/** Why the server's files cannot be read for now: it passes once the server is back or its agent updated. */
const HOST_FAILURES: ReadonlySet<string> = new Set(['agent_unreachable', 'agent_outdated', 'agent_bad_response']);
const RETRY_FIRST_MS = 2000;
const RETRY_MAX_MS = 15_000;

/** A record that is not found may come back (a folder moved and put back): looked for, seldom. */
function retryAfter({ error, code }: { error: string; code?: string }, failures: number): number | null {
  const reason = code ?? error;
  if (reason === 'conversation_missing') return RETRY_MAX_MS;
  return HOST_FAILURES.has(reason) ? Math.min(RETRY_FIRST_MS * 2 ** (failures - 1), RETRY_MAX_MS) : null;
}

/** The entries of a headless conversation, read through the hub from the harness's transcript on the conversation's server. */
export function useSessionTranscript(sessionId: number, harnessSessionId: string, paused: boolean) {
  const logRef = useRef<TranscriptLogHandle>(null);
  const reloadRef = useRef(noop);
  // Kept with the conversation it is about: what an earlier one answers late is not said of this one.
  const [failed, setFailed] = useState<{ source: TranscriptSource; code: string } | null>(null);
  const currentRef = useRef<TranscriptSource | null>(null);
  // Memoized because its identity is the identity of the conversation: a new one reloads it.
  const source = useMemo((): TranscriptSource => {
    const self: TranscriptSource = {
      read: async <T,>(query: string) => {
        const conversation = `conversation=${encodeURIComponent(harnessSessionId)}`;
        const result = await readSessionTranscript<T>(`/sessions/${sessionId}/transcript?${conversation}${query && `&${query}`}`);
        const body = result.body as { error?: string; code?: string; nextOffset?: number };
        const code = result.status === 200 ? null : body.code ?? body.error ?? null;
        if (currentRef.current === self) setFailed(code === null ? null : { source: self, code });
        // The file is shorter than what has been read of it: it is another file now, read again from the start.
        const asked = /^offset=(\d+)$/.exec(query);
        return asked && body.nextOffset !== undefined && body.nextOffset < Number(asked[1]) ? { status: 409, body: result.body } : result;
      },
      onConflict: () => reloadRef.current(),
      retryAfter,
    };
    return self;
  }, [sessionId, harnessSessionId]);
  currentRef.current = source;
  const feed = useTranscriptFeed(source, logRef, noop, paused);
  reloadRef.current = feed.retry;
  return { logRef, feed, failure: failed?.source === source ? failed.code : null };
}
