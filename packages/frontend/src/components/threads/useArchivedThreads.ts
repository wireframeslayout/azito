import { useEffect, useRef, useState } from 'react';
import { callApiWithStatus } from '../../api/contractClient';
import { useNotificationChannel } from '../../hooks/useNotificationChannel';
import { MIN_READ_INTERVAL_MS, type ThreadSummary } from '../../hooks/useThreads';
import { withRequestTimeout } from '../../lib/requestTimeout';

export const ARCHIVE_PAGE = 50;
/** The most the hub gives at once. */
const MAX_LIMIT = 500;

interface Listing {
  /** Newest activity first, as the hub gives them. */
  threads: ThreadSummary[];
  total: number;
}

export interface ArchivedThreads extends Listing {
  /** True once the list has been read. */
  loaded: boolean;
  /** Why the list could not be read again; what is shown is from before. */
  error: string | null;
  loadingMore: boolean;
  moreError: string | null;
}

const EMPTY: ArchivedThreads = { threads: [], total: 0, loaded: false, error: null, loadingMore: false, moreError: null };

async function readPage(offset: number, limit: number, cancel: AbortSignal): Promise<Listing> {
  const { status, body } = await withRequestTimeout((signal) => callApiWithStatus(
    'GET /api/threads', { query: { archived: 'true', limit: String(limit), offset: String(offset) } }, { signal },
  ), cancel);
  if (status !== 200 || !('threads' in body)) throw new Error('error' in body ? String(body.error) : `HTTP ${status}`);
  return body;
}

const unique = (threads: ThreadSummary[]): ThreadSummary[] => [...new Map(threads.map((thread) => [thread.id, thread])).values()];

/** The first `count`, from the start. Null when the list stopped being seen before a further page was asked for. */
async function readFirst(count: number, cancel: AbortSignal, seen: () => boolean): Promise<Listing | null> {
  const threads: ThreadSummary[] = [];
  let total = 0;
  for (let offset = 0; offset === 0 || offset < Math.min(count, total); offset += MAX_LIMIT) {
    if (offset > 0 && !seen()) return null;
    const page = await readPage(offset, Math.min(MAX_LIMIT, count - offset), cancel);
    threads.push(...page.threads);
    total = page.total;
  }
  return { threads: unique(threads), total };
}

/**
 * One page more. When the pages do not add up (something was archived or restored between them), all is read anew. Null
 * when that would be asked for while the list is not seen.
 */
async function readMore(have: Listing, cancel: AbortSignal, seen: () => boolean): Promise<Listing | null> {
  const count = have.threads.length + ARCHIVE_PAGE;
  const page = await readPage(have.threads.length, ARCHIVE_PAGE, cancel);
  const threads = unique([...have.threads, ...page.threads]);
  const whole = page.total === have.total && threads.length === Math.min(count, page.total);
  if (whole) return { threads, total: page.total };
  return seen() ? readFirst(count, cancel, seen) : null;
}

const messageOf = (err: unknown): string => (err instanceof Error ? err.message : String(err));

/**
 * One read at a time. A reread that is asked for is made at least `MIN_READ_INTERVAL_MS` after the last one; nothing is read
 * while the list is not seen, and it is read once when it is seen again.
 */
function startReading(change: (next: (now: ArchivedThreads) => ArchivedThreads) => void) {
  const cancel = new AbortController();
  let listing: Listing = { threads: [], total: 0 };
  let visible = false;
  let reading = false;
  let rereadAsked = true;
  let moreAsked = false;
  let readAt = -Infinity;
  let timer: ReturnType<typeof setTimeout> | undefined;

  const seen = () => visible && document.visibilityState !== 'hidden';
  const pump = () => {
    clearTimeout(timer);
    if (reading || cancel.signal.aborted || !seen() || !(rereadAsked || moreAsked)) return;
    const wait = moreAsked ? 0 : readAt + MIN_READ_INTERVAL_MS - Date.now();
    if (wait > 0) timer = setTimeout(pump, wait);
    else void run(moreAsked);
  };
  const run = async (more: boolean) => {
    reading = true;
    if (more) moreAsked = false;
    else rereadAsked = false;
    try {
      const read = more
        ? await readMore(listing, cancel.signal, seen)
        : await readFirst(Math.max(listing.threads.length, ARCHIVE_PAGE), cancel.signal, seen);
      if (read) {
        listing = read;
        change((now) => ({ ...now, ...listing, loaded: true, error: null, ...(more && { loadingMore: false }) }));
      } else if (more) moreAsked = true;
      else rereadAsked = true;
    } catch (err) {
      if (!cancel.signal.aborted) {
        change((now) => ({ ...now, ...(more ? { loadingMore: false, moreError: messageOf(err) } : { error: messageOf(err) }) }));
      }
    }
    reading = false;
    readAt = Date.now();
    pump();
  };

  document.addEventListener('visibilitychange', pump);
  return {
    reread: () => {
      rereadAsked = true;
      pump();
    },
    more: () => {
      moreAsked = true;
      change((now) => ({ ...now, loadingMore: true, moreError: null }));
      pump();
    },
    setVisible: (next: boolean) => {
      visible = next;
      pump();
    },
    stop: () => {
      cancel.abort();
      clearTimeout(timer);
      document.removeEventListener('visibilitychange', pump);
    },
  };
}

/** The archived threads, a page at a time, kept up to date while `isVisible`. */
export function useArchivedThreads(isVisible: boolean): ArchivedThreads & { reread: () => void; more: () => void } {
  const [state, setState] = useState(EMPTY);
  const reader = useRef<ReturnType<typeof startReading> | null>(null);

  useEffect(() => {
    const started = startReading(setState);
    reader.current = started;
    return () => {
      reader.current = null;
      started.stop();
    };
  }, []);
  useEffect(() => reader.current!.setVisible(isVisible), [isVisible]);

  const reread = () => reader.current?.reread();
  useNotificationChannel({ onThreadUpdated: reread, onConnected: reread });

  return { ...state, reread, more: () => reader.current?.more() };
}
