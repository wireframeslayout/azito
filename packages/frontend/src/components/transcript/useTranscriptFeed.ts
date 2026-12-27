import { useCallback, useEffect, useRef, useState, type RefObject } from 'react';
import { decideOlderPageContinuation } from './olderPaging';
import { transcriptEntryKey } from './transcriptEntryKey';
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

/** One entry the feed has read, with its stable key. */
export interface RecordedEntry {
  /** The recorded entry's own ID (see `transcriptEntryKey`), the same across reads and a feed made again. */
  key: string;
  entry: TranscriptEntry;
}

export interface TranscriptFeed {
  entries: TranscriptEntry[];
  loading: boolean;
  notFound: boolean;
  error: string | null;
  retry: () => void;
  /**
   * Reads what came since the last read now, not at the next turn of the clock. False when it could not.
   * `capture` is called with the IDs known after this read, before its entries are rendered.
   */
  readNow: (capture?: (keys: ReadonlySet<string>) => void) => Promise<boolean>;
  /** Everything this feed has read (its first page and what followed), in the order it arrived. */
  recordedEntries: () => RecordedEntry[];
  /** IDs of the entries this feed has read so far; null until a read has succeeded (the conversation is not known yet). */
  knownKeys: () => ReadonlySet<string> | null;
  older: OlderEntries;
  pendingInteraction: boolean;
  pendingQuestion: PendingQuestion | null;
  pendingContentIssue: PendingContentIssue | null;
  setPendingQuestion: (question: PendingQuestion) => void;
}

/** A conversation's entries: the end of it first, then what follows (every 2 s while visible) and, on demand, what came before. */
export function useTranscriptFeed(source: TranscriptSource, view: RefObject<TranscriptViewHandle | null>, onReset: () => void): TranscriptFeed {
  const [entries, setEntries] = useState<TranscriptEntry[]>([]);
  const [loading, setLoading] = useState(true);
  const [notFound, setNotFound] = useState(false);
  const [error, setError] = useState<string | null>(null);
  // 初回読み込みの再試行（エージェントに届かない等で失敗したとき、ポーリングは止まるため手動で再取得する）。
  const [retryTick, setRetryTick] = useState(0);
  const [loadingOlder, setLoadingOlder] = useState(false);
  const [pendingInteraction, setPendingInteraction] = useState(false);
  const [pendingQuestion, setPendingQuestion] = useState<PendingQuestion | null>(null);
  const [pendingContentIssue, setPendingContentIssue] = useState<PendingContentIssue | null>(null);
  const nextOffsetRef = useRef<number | null>(null);
  const readNowRef = useRef<(capture?: (keys: ReadonlySet<string>) => void) => Promise<boolean>>(async () => false);
  // このfeedが読んだ記録（照合の鍵として使う）。古いページは含めない。
  const recordedRef = useRef<RecordedEntry[]>([]);
  // 一度でも読み取りに成功したか。成功するまでは knownKeys() が null（照合は時刻まかせ）を返す。
  const readSucceededRef = useRef(false);

  // 世代トークン（Important #1）: 読み先が切り替わるたびに発行し直す。飛行中の
  // 非同期応答（初回読み込み・ポーリング・older 読み込み）は、応答受信時にこの値が発行時と一致する
  // 場合のみ state/ref を更新する。不一致（＝別セッションへ切り替え済み、またはアンマウント済み）
  // なら黙って破棄し、旧セッションのエントリが新セッションの表示に混入するのを防ぐ。
  const generationRef = useRef(0);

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
    if (loadingOlderInFlightRef.current || !hasOlderRef.current || startOffsetRef.current === null) return;
    const myGeneration = generationRef.current;
    loadingOlderInFlightRef.current = true;
    setLoadingOlder(true);
    try {
      const { status, body } = await source.read<ReadSessionBeforeResult | TranscriptErrorResponse>(`before=${startOffsetRef.current}`);
      if (generationRef.current !== myGeneration) return; // 別セッションへ切替済み: 破棄
      if (status !== 200 || isErrorResponse(body)) return; // 一時的なエラー: 次回のスクロール到達で再試行
      if (body.entries.length > 0) {
        view.current?.keepPlace();
        setEntries((prev) => [...body.entries, ...prev]);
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
  }, [source, view]);

  // 初回読み込み: 読み先が切り替わる毎に全状態をリセットして末尾から取得する。
  useEffect(() => {
    generationRef.current += 1;
    const myGeneration = generationRef.current;
    setLoading(true);
    setNotFound(false);
    setError(null);
    setEntries([]);
    setPendingInteraction(false);
    setPendingQuestion(null);
    setPendingContentIssue(null);
    onReset();
    setLoadingOlder(false);
    nextOffsetRef.current = null;
    recordedRef.current = [];
    readSucceededRef.current = false;
    startOffsetRef.current = null;
    hasOlderRef.current = false;
    loadingOlderInFlightRef.current = false;
    emptyOlderStreakRef.current = 0;
    view.current?.reset();

    source.read<ReadSessionResult | TranscriptErrorResponse>('')
      .then(({ status, body }) => {
        if (generationRef.current !== myGeneration) return;
        if (status === 409 && source.onConflict) { source.onConflict(); return; }
        if (status === 404) {
          setNotFound(true);
          setLoading(false);
          return;
        }
        if (status !== 200 || isErrorResponse(body)) {
          setError(isErrorResponse(body) ? body.error : `HTTP ${status}`);
          setLoading(false);
          return;
        }
        readSucceededRef.current = true;
        setEntries(body.entries);
        recordedRef.current = body.entries.map((entry) => ({ key: transcriptEntryKey(entry), entry }));
        nextOffsetRef.current = body.nextOffset;
        startOffsetRef.current = body.startOffset;
        hasOlderRef.current = body.hasOlder;
        setPendingInteraction(body.pendingInteraction ?? false);
        setPendingQuestion(body.pendingQuestion ?? null);
        setPendingContentIssue(body.pendingContentIssue ?? null);
        setLoading(false);
        view.current?.showEnd();
      })
      .catch((err) => {
        if (generationRef.current !== myGeneration) return;
        setError(err instanceof Error ? err.message : String(err));
        setLoading(false);
      });

    return () => {
      // アンマウント/次セッションへの切替直前にも世代を進め、直後にまだ飛行中の応答を確実に破棄する。
      generationRef.current += 1;
    };
  }, [source, view, retryTick, onReset]);

  // ライブ追従: 2秒間隔でoffset以降を取得し追記する。タブが非表示の間は取得しない。
  useEffect(() => {
    if (loading || notFound || error) return;

    let inFlight = false;
    // One read after another, so that two never ask from the same place.
    let reading: Promise<boolean> = Promise.resolve(true);
    // The conversation these reads are of. One still waiting its turn when it is switched must not run: it would ask the old
    // conversation from the new one's place, and what it answered would count as the new one's.
    const conversation = generationRef.current;
    let stopped = false;

    // IDs learned while a message is on its way out (a read that was already in flight before it was sent, or the read
    // just made) are handed to it before these entries are rendered, so they are not taken for the sent message.
    const captures = new Set<(keys: ReadonlySet<string>) => void>();
    const notifyCaptured = (): void => {
      if (captures.size === 0) return;
      const keys = new Set(recordedRef.current.map((item) => item.key));
      for (const capture of [...captures]) capture(keys);
    };

    const read = async (): Promise<boolean> => {
      if (stopped || generationRef.current !== conversation || nextOffsetRef.current === null) return false;
      const myGeneration = conversation;
      const readStart = nextOffsetRef.current;
      try {
        const { status, body } = await source.read<ReadSessionResult | TranscriptErrorResponse>(`offset=${readStart}`);
        if (generationRef.current !== myGeneration) return false;
        if (status === 409 && source.onConflict) { source.onConflict(); return false; }
        if (status === 404) {
          setNotFound(true);
          return false;
        }
        if (status !== 200 || isErrorResponse(body)) {
          // 一時的なサーバーエラー: 次回tickでリトライする（UIには出さない、ポーリングは継続）
          return false;
        }
        nextOffsetRef.current = body.nextOffset;
        setPendingInteraction(body.pendingInteraction ?? false);
        setPendingQuestion(body.pendingQuestion ?? null);
        setPendingContentIssue(body.pendingContentIssue ?? null);
        if (body.entries.length > 0) {
          recordedRef.current = [...recordedRef.current, ...body.entries.map((entry) => ({ key: transcriptEntryKey(entry), entry }))];
        }
        notifyCaptured();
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

    const readNow = (capture?: (keys: ReadonlySet<string>) => void): Promise<boolean> => {
      if (capture) captures.add(capture);
      const done = (reading = reading.then(() => read(), () => read()));
      if (capture) void done.finally(() => { captures.delete(capture); });
      return done;
    };
    readNowRef.current = readNow;

    const tick = async () => {
      // A slow read is not joined by more of them from the clock.
      if (inFlight || document.visibilityState !== 'visible') return;
      inFlight = true;
      await readNow();
      inFlight = false;
    };

    const intervalId = setInterval(tick, POLL_INTERVAL_MS);
    const onVisibilityChange = () => {
      if (document.visibilityState === 'visible') tick();
    };
    document.addEventListener('visibilitychange', onVisibilityChange);

    return () => {
      stopped = true;
      clearInterval(intervalId);
      captures.clear();
      readNowRef.current = async () => false;
      document.removeEventListener('visibilitychange', onVisibilityChange);
    };
  }, [source, view, loading, notFound, error]);

  const retry = useCallback(() => setRetryTick((n) => n + 1), []);
  const readNow = useCallback((capture?: (keys: ReadonlySet<string>) => void) => readNowRef.current(capture), []);
  const recordedEntries = useCallback(() => [...recordedRef.current], []);
  const knownKeys = useCallback(
    () => (readSucceededRef.current ? new Set(recordedRef.current.map((item) => item.key)) : null),
    [],
  );

  return {
    entries,
    loading,
    notFound,
    error,
    retry,
    readNow,
    recordedEntries,
    knownKeys,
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
  };
}
