import { useMemo, useRef } from 'react';
import { readConversation } from '../transcript/readTranscript';
import { useTranscriptFeed, type TranscriptSource } from '../transcript/useTranscriptFeed';
import type { TranscriptLogHandle } from '../transcript/TranscriptLog';

const NOTHING_YET = { entries: [], nextOffset: 0, truncated: false, startOffset: 0, hasOlder: false };
const noop = () => {};

/** The entries of a headless conversation, read from the harness's own transcript. */
export function useSessionTranscript(harnessSessionId: string, paused: boolean) {
  // Memoized because its identity is the identity of the conversation: a new one reloads it.
  const source = useMemo((): TranscriptSource => ({
    read: async <T,>(query: string) => {
      const result = await readConversation<T>(`/transcripts/claude/${encodeURIComponent(harnessSessionId)}?${query}`);
      // Before the first message the agent has written no file yet: an empty conversation, not a missing one.
      return result.status === 404 ? { status: 200, body: NOTHING_YET as T } : result;
    },
  }), [harnessSessionId]);
  const logRef = useRef<TranscriptLogHandle>(null);
  return { logRef, feed: useTranscriptFeed(source, logRef, noop, paused) };
}
