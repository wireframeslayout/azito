import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { decideOlderPageContinuation } from './olderPaging';
import { isErrorResponse } from './transcriptFormat';
import type {
  PendingContentIssue,
  PendingQuestion,
  ReadSessionBeforeResult,
  ReadSessionResult,
  TranscriptEntry,
  TranscriptErrorResponse,
} from './transcriptTypes';

const POLL_INTERVAL_MS = 2000;

/** Where a conversation's entries are read from. Must keep its identity while it names the same conversation. */
export interface TranscriptSource {
  /** `query`: '' for the end of the conversation, `offset=N` for what came after, `before=N` for what came before. */
  read: <T>(query: string) => Promise<{ status: number; body: T }>;
  /** A 409: what was asked for is no longer part of this conversation. Not set: it is an ordinary error. */
  onConflict?: () => void;
  /**
   * For a failure expected to pass by itself (the conversation's server is away, its record not there just now): how long
   * to wait before reading again, `failures` being how many there were in a row; null when it is not one. Such a first read
   * is made again on its own, nothing is read before the wait is over, and a 404 does not take away what is shown.
   * Not set, or null: a failed first read stays failed.
   */
  retryAfter?: (body: { error: string; code?: string }, failures: number) => number | null;
}

/** What the view does to keep its place as entries arrive (see TranscriptLog). */
export interface TranscriptViewHandle {
  /** Another conversation: forget the scroll position. */
  reset: () => void;
  /** The first entries are about to be rendered: show their end. */
  showEnd: () => void;
  /** Older entries are about to be put in front: keep what is on screen where it is. */
  keepPlace: () => void;
  /** New entries were added at the end. */
  appended: (count: number) => void;
}

export interface OlderEntries {
  loadingOlder: boolean;
  /** Advances to ask for more without the entries changing (an empty page that moved the start). */
  retryVersion: number;
  hasOlder: () => boolean;
  inFlight: () => boolean;
  /** The person scrolled to the top again: empty pages in a row are counted afresh. */
  resetEmptyStreak: () => void;
  load: () => Promise<void>;
}

export interface TranscriptFeed {
  entries: TranscriptEntry[];
  /** The number of entries put in front by loading older entries: an entry's position without them is `index - prepended`. */
  prepended: number;
  loading: boolean;
  notFound: boolean;
  error: string | null;
  retry: () => void;
  /** Reads what came since the last read now, not at the next turn of the clock. False when it could not. */
  readNow: () => Promise<boolean>;
  older: OlderEntries;
  pendingInteraction: boolean;
  pendingQuestion: PendingQuestion | null;
  pendingContentIssue: PendingContentIssue | null;
  setPendingQuestion: (question: PendingQuestion) => void;
  /** Some page left pictures and files out: the agent of the server is too old to tell them. */
  mediaUnsupported: boolean;
}

/** A conversation's entries: the end of it first, then what follows (every 2 s while visible) and, on demand, what came before. */
export function useTranscriptFeed(source: TranscriptSource, view: RefObject<TranscriptViewHandle | null>, onReset: () => void, paused = false): TranscriptFeed {
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [prepended, setPrepended] = useState(0);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 初回読み込みの再試行（エージェントに届かない等で失敗したとき、ポーリングは止まるため手動で再取得する）。
  const [retryTick, setRetryTick] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pendingInteraction, setPendingInteraction] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);
  const [pendingContentIssue, setPendingContentIssue] = useState<PendingContentIssue | null>(null);
  const [mediaUnsupported, setMediaUnsupported] = useState(false);
  const nextOffsetRef = useRef<number | null>(null);
  const readNowRef = useRef<() => Promise<boolean>>(async () => false);
  const pausedRef = useRef(paused);
  pausedRef.current = paused;

  // 世代トークン（Important #1）: 読み先が切り替わるたびに発行し直す。飛行中の
  // 非同期応答（初回読み込み・ポーリング・older 読み込み）は、応答受信時にこの値が発行時と一致する
  // 場合のみ state/ref を更新する。不一致（＝別セッションへ切り替え済み、またはアンマウント済み）
  // なら黙って破棄し、旧セッションのエントリが新セッションの表示に混入するのを防ぐ。
  const generationRef = useRef(0);
  const wasPausedRef = useRef(false);

  // 上方向ページング（Issue #69 Phase C）: startOffsetRef/hasOlderRef が判定の正（UI表示は
  // loadingOlder state のみに依存し、hasOlder 自体は再レンダー不要なため ref だけで持つ）。
  const startOffsetRef = useRef<number | null>(null);
  const hasOlderRef = useRef(false);
  const loadingOlderInFlightRef = useRef(false);
  // 空ページ（巨大行が読めず飛ばされた）の連続回数と、続き読み込みを再発火させるための版数。
  const emptyOlderStreakRef = useRef(0);
  const [olderRetryVersion, setOlderRetryVersion] = useState(0);

  // before=startOffset で過去分を1回だけ取得し、entries の先頭に prepend する。多重発火は inFlight フラグで防ぐ。
  const loadOlder = useCallback(async () => {
    if (pausedRef.current || loadingOlderInFlightRef.current || !hasOlderRef.current || startOffsetRef.current === null) return;
    const myGeneration = generationRef.current;
    loadingOlderInFlightRef.current = true;
    setLoadingOlder(true);
    try {
      const { status, body } = await source.read<ReadSessionBeforeResult | TranscriptErrorResponse>(`before=${startOffsetRef.current}`);
      if (generationRef.current !== myGeneration || pausedRef.current) return; // 別セッションへ切替済み/非表示: 破棄
      if (status !== 200 || isErrorResponse(body)) return; // 一時的なエラー: 次回のスクロール到達で再試行
      if (body.mediaUnsupported) setMediaUnsupported(true);
      if (body.entries.length > 0) {
        view.current?.keepPlace();
        setEntries((prev) => [...body.entries, ...prev]);
        setPrepended((n) => n + body.entries.length);
      }
      const previousStart = startOffsetRef.current;
      startOffsetRef.current = body.prevOffset;
      hasOlderRef.current = body.hasOlder;
      // entries が空でも offset が前進して hasOlder なら、state が変わらず自動の続き読み込みが動かないため、
      // 版数を進めて続きを要求する（連続回数には上限がある）。
      const outcome = decideOlderPageContinuation(
        previousStart,
        { entryCount: body.entries.length, prevOffset: body.prevOffset, hasOlder: body.hasOlder },
        emptyOlderStreakRef.current,
      );
      emptyOlderStreakRef.current = outcome.emptyStreak;
      if (outcome.continuePaging) setOlderRetryVersion((v) => v + 1);
    } catch {
      // ネットワーク一時エラー: 次回のスクロール到達で再試行
    } finally {
      if (generationRef.current === myGeneration) {
        loadingOlderInFlightRef.current = false;
        setLoadingOlder(false);
      }
    }
  }, [source, view, paused]);

  // 初回読み込み: 読み先が切り替わる毎に全状態をリセットして末尾から取得する。
  useEffect(() => {
    generationRef.current += 1;
    const myGeneration = generationRef.current;
    setLoading(true);
    setNotFound(false);
    setError(null);
    setEntries([]);
    setPrepended(0);
    setPendingInteraction(false);
    setPendingQuestion(null);
    setPendingContentIssue(null);
    setMediaUnsupported(false);
    onReset();
    setLoadingOlder(false);
    nextOffsetRef.current = null;
    startOffsetRef.current = null;
    hasOlderRef.current = false;
    loadingOlderInFlightRef.current = false;
    emptyOlderStreakRef.current = 0;
    view.current?.reset();

    let failures = 0;
    let delay = 0;
    let timer: ReturnType<typeof setTimeout> | undefined;
    // Nothing is reset for another try: what is on screen (why it failed) stays until a read succeeds.
    const tryLater = () => {
      timer = setTimeout(() => {
        if (!pausedRef.current && document.visibilityState === 'visible') load();
        else tryLater();
      }, delay);
    };
    const load = () => source.read<ReadSessionResult | TranscriptErrorResponse>('')
      .then(({ status, body }) => {
        if (generationRef.current !== myGeneration) return;
        if (status === 409 && source.onConflict) { source.onConflict(); return; }
        if (status !== 200 || isErrorResponse(body)) {
          const wait = isErrorResponse(body) ? source.retryAfter?.(body, failures + 1) ?? null : null;
          setNotFound(status === 404);
          setError(status === 404 ? null : isErrorResponse(body) ? body.error : `HTTP ${status}`);
          setLoading(false);
          if (wait !== null) {
            failures += 1;
            delay = wait;
            tryLater();
          }
          return;
        }
        setNotFound(false);
        setError(null);
        setEntries(body.entries);
        nextOffsetRef.current = body.nextOffset;
        startOffsetRef.current = body.startOffset;
        hasOlderRef.current = body.hasOlder;
        setPendingInteraction(body.pendingInteraction ?? false);
        setPendingQuestion(body.pendingQuestion ?? null);
        setPendingContentIssue(body.pendingContentIssue ?? null);
        setMediaUnsupported(body.mediaUnsupported === true);
        setLoading(false);
        view.current?.showEnd();
      })
      .catch((err) => {
        if (generationRef.current !== myGeneration) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
        // The hub itself may be away for a moment while the server is waited for.
        if (delay > 0) tryLater();
      });
    void load();

    return () => {
      // アンマウント/次セッションへの切替直前にも世代を進め、直後にまだ飛行中の応答を確実に破棄する。
      generationRef.current += 1;
      clearTimeout(timer);
    };
  }, [source, view, retryTick, onReset]);

  // ライブ追従: 2秒間隔でoffset以降を取得し追記する。タブが非表示の間は取得しない。
  useEffect(() => {
    if (paused) { wasPausedRef.current = true; return; }
    if (loading || notFound || error) return;

    let inFlight = false;
    // One read after another, so that two never ask from the same place.
    let reading: Promise<boolean> = Promise.resolve(true);
    // The conversation these reads are of. One still waiting its turn when it is switched must not run: it would ask the old
    // conversation from the new one's place, and what it answered would count as the new one's.
    const conversation = generationRef.current;
    let stopped = false;
    // Only for a source that says which failures pass. Kept by the read itself, so that no caller of it goes around the wait.
    let failures = 0;
    let notBefore = 0;

    const read = async (): Promise<boolean> => {
      if (stopped || generationRef.current !== conversation || nextOffsetRef.current === null || Date.now() < notBefore) return false;
      const myGeneration = conversation;
      try {
        const { status, body } = await source.read<ReadSessionResult | TranscriptErrorResponse>(`offset=${nextOffsetRef.current}`);
        // Stopped meanwhile: what comes next asks from the same place again, so this answer is not taken.
        if (stopped || generationRef.current !== myGeneration) return false;
        if (status === 409 && source.onConflict) { source.onConflict(); return false; }
        if (status !== 200 || isErrorResponse(body)) {
          const wait = isErrorResponse(body) ? source.retryAfter?.(body, failures + 1) ?? null : null;
          if (wait !== null) {
            failures += 1;
            // Half a turn early, so that the clock's own drift does not put the read off by a whole turn.
            notBefore = Date.now() + wait - POLL_INTERVAL_MS / 2;
          } else if (status === 404) {
            setNotFound(true);
          }
          // 一時的なサーバーエラー: 次回tickでリトライする（UIには出さない、ポーリングは継続）
          return false;
        }
        failures = 0;
        notBefore = 0;
        nextOffsetRef.current = body.nextOffset;
        setPendingInteraction(body.pendingInteraction ?? false);
        setPendingQuestion(body.pendingQuestion ?? null);
        setPendingContentIssue(body.pendingContentIssue ?? null);
        if (body.mediaUnsupported) setMediaUnsupported(true);
        if (body.entries.length > 0) {
          setEntries((prev) => [...prev, ...body.entries]);
          view.current?.appended(body.entries.length);
        }
        return true;
      } catch {
        // ネットワーク一時エラー: 次回tickでリトライする（UIには出さない）
        return false;
      }
    };

    const readNow = (): Promise<boolean> => (reading = reading.then(read, read));
    readNowRef.current = readNow;

    const tick = async () => {
      // A slow read is not joined by more of them from the clock.
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      await readNow();
      inFlight = false;
    };

    // What came while nothing was read is read at once.
    if (wasPausedRef.current) {
      wasPausedRef.current = false;
      void tick();
    }
    const intervalId = setInterval(tick, POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stopped = true;
      clearInterval(intervalId);
      readNowRef.current = async () => false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [source, view, loading, notFound, error, paused]);

  const retry = useCallback(() => setRetryTick((n) => n + 1), []);
  const readNow = useCallback(() => readNowRef.current(), []);

  return {
    entries,
    prepended,
    loading,
    notFound,
    error,
    retry,
    readNow,
    older: {
      loadingOlder,
      retryVersion: olderRetryVersion,
      hasOlder: () => hasOlderRef.current,
      inFlight: () => loadingOlderInFlightRef.current,
      resetEmptyStreak: () => { emptyOlderStreakRef.current = 0; },
      load: loadOlder,
    },
    pendingInteraction,
    pendingQuestion,
    pendingContentIssue,
    setPendingQuestion,
    mediaUnsupported,
  };
}
