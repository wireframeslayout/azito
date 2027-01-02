import { useCallback, useEffect, useImperativeHandle, useLayoutEffect, useMemo, useRef, useState, type ReactNode, type Ref } from 'react';
import { useTranslation } from 'react-i18next';
import { Button, EmptyState, LoadingState, Notice } from '../ui';
import { MediaScopeContext, type MediaScope } from './mediaScope';
import { Icon } from '../ui/Icon';
import { DateDivider } from './DateDivider';
import { groupEntries, isInserted, type EntryGroup } from './groupEntries';
import { nextNearBottom } from './scrollFollow';
import BubbleEntry from './styles/BubbleEntry';
import ReplyActions, { type ReplyActionsModel } from './ReplyActions';
import { InsertedRow } from './styles/InsertedRow';
import { MessageRow } from '../messages/inline/MessageRow';
import EntryMarks from '../chat/marks/MarkRow';
import { useMarkPressGuard } from '../chat/marks/useMarkPressGuard';
import SendingBubble, { type ProvisionalMessage } from './SendingBubble';
import { dateKeyOf, formatDateSeparator } from './transcriptFormat';
import type { TranscriptEntry } from './transcriptTypes';
import type { OlderEntries, TranscriptViewHandle } from './useTranscriptFeed';

/** For a view that shows no conversation (loading, an error, a window with none yet): there are no older entries to ask for. */
export const NO_OLDER_ENTRIES: OlderEntries = {
  loadingOlder: false,
  retryVersion: 0,
  hasOlder: () => false,
  inFlight: () => false,
  resetEmptyStreak: () => {},
  load: async () => {},
};

const NO_PROVISIONAL: readonly ProvisionalMessage[] = [];

interface TranscriptAnchor {
  candidates: TranscriptAnchorCandidate[];
  immediate: boolean;
  previousScrollHeight: number;
  previousScrollTop: number;
}

interface TranscriptAnchorCandidate {
  uuid: string;
  blockIndex: number;
  top: number;
}

function transcriptEntryElement(container: HTMLElement, uuid: string, blockIndex: number): HTMLElement | null {
  return [...container.querySelectorAll<HTMLElement>('[data-transcript-entry]')]
    .find((element) => element.dataset.transcriptEntry === uuid && Number(element.dataset.transcriptBlockIndex) === blockIndex) ?? null;
}

function visibleTranscriptAnchor(container: HTMLElement, row: HTMLElement): TranscriptAnchorCandidate | null {
  if (!container.contains(row) || row.getClientRects().length === 0 || row.closest('details:not([open])')) return null;
  const bounds = container.getBoundingClientRect();
  const rect = row.getBoundingClientRect();
  if (rect.height <= 0 || rect.bottom <= bounds.top || rect.top >= bounds.bottom) return null;
  const uuid = row.dataset.transcriptEntry;
  const blockIndex = Number(row.dataset.transcriptBlockIndex);
  return uuid && Number.isInteger(blockIndex) ? { uuid, blockIndex, top: rect.top } : null;
}

function findVisibleTranscriptAnchors(container: HTMLElement): TranscriptAnchorCandidate[] {
  return [...container.querySelectorAll<HTMLElement>('[data-transcript-entry][data-transcript-block-index]')]
    .flatMap((row) => {
      const candidate = visibleTranscriptAnchor(container, row);
      return candidate ? [candidate] : [];
    })
    .sort((a, b) => a.top - b.top || a.blockIndex - b.blockIndex);
}

function firstVisibleTranscriptAnchor(container: HTMLElement, candidates: TranscriptAnchorCandidate[]): TranscriptAnchorCandidate | null {
  for (const candidate of candidates) {
    const row = transcriptEntryElement(container, candidate.uuid, candidate.blockIndex);
    if (!row || row.getClientRects().length === 0 || row.closest('details:not([open])')) continue;
    const rect = row.getBoundingClientRect();
    if (rect.height > 0) return { ...candidate, top: candidate.top };
  }
  return null;
}

/** A forked conversation: the line that says where it was forked from, and what it took over, folded above that line. */
export interface TranscriptFork {
  divider: ReactNode;
  /** Null while the log has not been read back to where what was taken over ends: the line is then at the top. */
  folded: {
    entries: TranscriptEntry[];
    /** How to read what came before, where that is not read from the conversation itself. */
    older?: OlderEntries;
    /** `entries` are being read, after `onOpen`. */
    loading?: boolean;
    onOpen?: () => void;
    /** Whose pictures `entries` hold, when that is not the conversation on screen. */
    mediaScope?: MediaScope;
  } | null;
}

export interface TranscriptLogHandle extends TranscriptViewHandle {
  scrollToBottom: (behavior: ScrollBehavior) => void;
}

export interface TranscriptLogProps {
  ref?: Ref<TranscriptLogHandle>;
  entries: TranscriptEntry[];
  loading: boolean;
  notFound: boolean;
  error: string | null;
  /** Shown under the error title: what the error means to a person. */
  errorDescription?: string | null;
  /** Overrides the state copy where the screen has its own words (both chat entry points use this). */
  loadingMessage?: string;
  notFoundTitle?: string;
  notFoundDescription?: string;
  notFoundAction?: ReactNode;
  errorTitle?: string;
  errorAction?: ReactNode;
  emptyTitle?: string;
  emptyDescription?: string;
  emptyAction?: ReactNode;
  onRetry?: () => void;
  older: OlderEntries;
  agentLabel: string;
  /** Messages typed and not yet in the record, drawn after the recorded entries in the same bubble. */
  provisional?: readonly ProvisionalMessage[];
  /** Terminal echo IDs mapped to the exact recorded entry UUID that replaced them. */
  mediaMatches?: ReadonlyMap<string, string>;
  /** Below the last entry: what is going on now, and what waits for an answer. */
  footer?: ReactNode;
  /** True while something in the footer that was not there before should be kept in view. */
  followFooter?: readonly boolean[];
  /**
   * Shown wherever there are no entries to draw (nothing yet, not found, cannot be read): what is going on in the
   * conversation and waits for an answer does not depend on reading its record.
   */
  emptyState?: ReactNode;
  /** `entries` are then what came after the fork. */
  fork?: TranscriptFork;
  /** What can be done from a reply that ended a turn. Must keep its identity while it answers the same. */
  replyActions?: (uuid: string) => ReplyActionsModel;
  /** Pictures and files were left out: the agent of the server is too old to tell them. */
  mediaUnsupported?: boolean;
}

/** The entries of a conversation, scrolled like a chat: it follows the end while the person is there, and holds still while they read. */
export default function TranscriptLog({
  ref,
  entries,
  loading,
  notFound,
  error,
  errorDescription,
  loadingMessage,
  notFoundTitle,
  notFoundDescription,
  notFoundAction,
  errorTitle,
  errorAction,
  emptyTitle,
  emptyDescription,
  emptyAction,
  onRetry,
  older,
  agentLabel,
  provisional = NO_PROVISIONAL,
  mediaMatches,
  footer,
  followFooter,
  emptyState,
  fork,
  replyActions,
  mediaUnsupported,
}: TranscriptLogProps) {
  const { t, i18n } = useTranslation('transcript');
  const markPresses = useMarkPressGuard();
  const [newCount, setNewCount] = useState(0);
  const containerRef = useRef<HTMLDivElement>(null);
  const sentinelRef = useRef<HTMLDivElement>(null);
  const contentRef = useRef<HTMLDivElement>(null);
  const pendingInitialScrollRef = useRef(false);
  const nearBottomRef = useRef(true);
  const lastScrollTopRef = useRef(0);
  const pendingAnchorRef = useRef<TranscriptAnchor | null>(null);
  const anchorObserverRef = useRef<ResizeObserver | null>(null);
  const anchorMutationObserverRef = useRef<MutationObserver | null>(null);
  const anchorStopTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorMaxTimerRef = useRef<ReturnType<typeof setTimeout> | null>(null);
  const anchorCompensationTopRef = useRef<number | null>(null);
  const anchorContainerRef = useRef<HTMLDivElement | null>(null);
  const [showInherited, setShowInherited] = useState(false);
  // While what was taken over is folded, everything older is part of it: nothing is read for what is not shown.
  const folded = fork?.folded;
  const paging = !folded ? older : showInherited ? folded.older ?? older : NO_OLDER_ENTRIES;
  const inherited = folded?.entries;
  const { load: loadOlder, retryVersion } = paging;
  // Read through a ref so that the effects below do not restart at every render.
  const olderRef = useRef(paging);
  olderRef.current = paging;

  const stopAnchorTracking = useCallback(() => {
    if (anchorContainerRef.current) anchorContainerRef.current.style.overflowAnchor = '';
    anchorContainerRef.current = null;
    anchorObserverRef.current?.disconnect();
    anchorObserverRef.current = null;
    anchorMutationObserverRef.current?.disconnect();
    anchorMutationObserverRef.current = null;
    if (anchorStopTimerRef.current !== null) clearTimeout(anchorStopTimerRef.current);
    if (anchorMaxTimerRef.current !== null) clearTimeout(anchorMaxTimerRef.current);
    anchorStopTimerRef.current = null;
    anchorMaxTimerRef.current = null;
    anchorCompensationTopRef.current = null;
    pendingAnchorRef.current = null;
  }, []);

  const observeAnchorMutations = useCallback((content: HTMLElement) => {
    if (anchorMutationObserverRef.current) return;
    anchorMutationObserverRef.current = new MutationObserver(() => {
      if (nearBottomRef.current) {
        stopAnchorTracking();
        return;
      }
      if (anchorStopTimerRef.current !== null) clearTimeout(anchorStopTimerRef.current);
      anchorStopTimerRef.current = setTimeout(stopAnchorTracking, 1000);
      requestAnimationFrame(() => {
        const current = pendingAnchorRef.current;
        const scrollContainer = containerRef.current;
        if (!current || !scrollContainer || nearBottomRef.current) return;
        const candidate = firstVisibleTranscriptAnchor(scrollContainer, current.candidates);
        if (candidate) {
          const currentRow = transcriptEntryElement(scrollContainer, candidate.uuid, candidate.blockIndex);
          const movement = currentRow ? currentRow.getBoundingClientRect().top - candidate.top : 0;
          if (Math.abs(movement) > 0.5) {
            scrollContainer.scrollTop += movement;
            anchorCompensationTopRef.current = scrollContainer.scrollTop;
          }
        } else {
          scrollContainer.scrollTop = current.previousScrollTop + (scrollContainer.scrollHeight - current.previousScrollHeight);
          anchorCompensationTopRef.current = scrollContainer.scrollTop;
        }
        pendingAnchorRef.current = {
          ...current,
          candidates: candidate ? [candidate, ...current.candidates.filter((item) => item.uuid !== candidate.uuid || item.blockIndex !== candidate.blockIndex)] : [],
          previousScrollHeight: scrollContainer.scrollHeight,
          previousScrollTop: scrollContainer.scrollTop,
        };
      });
    });
    anchorMutationObserverRef.current.observe(content, { subtree: true, childList: true, attributes: true, attributeFilter: ['open'] });
  }, [stopAnchorTracking]);

  const scrollToBottom = useCallback((behavior: ScrollBehavior) => {
    const el = containerRef.current;
    if (!el) return;
    stopAnchorTracking();
    el.scrollTo({ top: el.scrollHeight, behavior });
    nearBottomRef.current = true;
    setNewCount(0);
  }, [stopAnchorTracking]);

  useImperativeHandle(ref, () => ({
    scrollToBottom,
    reset: () => {
      setNewCount(0);
      stopAnchorTracking();
      pendingInitialScrollRef.current = false;
      nearBottomRef.current = true;
      lastScrollTopRef.current = 0;
    },
    showEnd: () => { pendingInitialScrollRef.current = true; },
    keepPlace: () => {
      const container = containerRef.current;
      if (!container) return;
      stopAnchorTracking();
      anchorContainerRef.current = container;
      container.style.overflowAnchor = 'none';
      anchorMaxTimerRef.current = setTimeout(stopAnchorTracking, 5000);
      if (contentRef.current) observeAnchorMutations(contentRef.current);
      pendingAnchorRef.current = {
        candidates: findVisibleTranscriptAnchors(container),
        immediate: true,
        previousScrollHeight: container.scrollHeight,
        previousScrollTop: container.scrollTop,
      };
    },
    appended: (count) => {
      if (nearBottomRef.current) requestAnimationFrame(() => scrollToBottom('smooth'));
      else setNewCount((c) => c + count);
    },
  }), [observeAnchorMutations, scrollToBottom, stopAnchorTracking]);

  const handleScroll = useCallback(() => {
    const el = containerRef.current;
    if (!el) return;
    nearBottomRef.current = nextNearBottom(nearBottomRef.current, lastScrollTopRef.current, el);
    lastScrollTopRef.current = el.scrollTop;
    if (nearBottomRef.current) {
      stopAnchorTracking();
      setNewCount(0);
      return;
    }
    const anchor = pendingAnchorRef.current;
    const compensationTop = anchorCompensationTopRef.current;
    if (compensationTop !== null && el.scrollTop === compensationTop) {
      anchorCompensationTopRef.current = null;
    } else if (anchor) {
      anchorCompensationTopRef.current = null;
      const candidates = findVisibleTranscriptAnchors(el);
      if (candidates.length > 0) {
        pendingAnchorRef.current = {
          ...anchor,
          candidates,
          immediate: anchor.immediate,
          previousScrollHeight: el.scrollHeight,
          previousScrollTop: el.scrollTop,
        };
        for (const candidate of candidates) {
          const row = transcriptEntryElement(el, candidate.uuid, candidate.blockIndex);
          if (row) anchorObserverRef.current?.observe(row);
        }
      } else if (anchor.immediate) {
        pendingAnchorRef.current = { ...anchor, previousScrollHeight: el.scrollHeight, previousScrollTop: el.scrollTop };
      } else {
        stopAnchorTracking();
      }
    }
    if (nearBottomRef.current) setNewCount(0);
  }, [stopAnchorTracking]);

  // 上方向ページングのトリガー: センチネル（先頭に置いたダミー要素）がスクロールコンテナ内で
  // 可視になったら loadOlder を呼ぶ。hasOlder/inFlight の判定は loadOlder 内部で行う。
  useEffect(() => {
    if (loading || notFound || error) return;
    const sentinel = sentinelRef.current;
    const container = containerRef.current;
    if (!sentinel || !container) return;

    const observer = new IntersectionObserver(
      (observerEntries) => {
        if (observerEntries[0]?.isIntersecting) {
          olderRef.current.resetEmptyStreak(); // 新しいスクロール操作: 空ページの連続回数を数え直す
          void loadOlder();
        }
      },
      { root: container, threshold: 0 },
    );
    observer.observe(sentinel);

    return () => observer.disconnect();
  }, [loading, notFound, error, loadOlder]);

  // 初回表示は描画確定後に同期で最下部へ置く（rAF では content-visibility の仮高さ確定前に空振りする）。
  useLayoutEffect(() => {
    if (!pendingInitialScrollRef.current || loading) return;
    const el = containerRef.current;
    if (!el) return;
    pendingInitialScrollRef.current = false;
    el.scrollTop = el.scrollHeight;
    nearBottomRef.current = true;
    lastScrollTopRef.current = el.scrollTop;
  }, [loading, entries, provisional]);

  // Prepend changes the content above the row being read. Correct the row before paint, then follow
  // its position while content above it finishes laying out.
  useLayoutEffect(() => {
    const anchor = pendingAnchorRef.current;
    if (!anchor?.immediate) return;
    if (nearBottomRef.current) {
      stopAnchorTracking();
      return;
    }
    const container = containerRef.current;
    if (!container) return;
    const candidate = firstVisibleTranscriptAnchor(container, anchor.candidates);
    if (candidate) {
      const row = transcriptEntryElement(container, candidate.uuid, candidate.blockIndex);
      const delta = row ? row.getBoundingClientRect().top - candidate.top : 0;
      if (Math.abs(delta) > 0.5) {
        container.scrollTop += delta;
        anchorCompensationTopRef.current = container.scrollTop;
      }
    } else {
      container.scrollTop = anchor.previousScrollTop + (container.scrollHeight - anchor.previousScrollHeight);
      anchorCompensationTopRef.current = container.scrollTop;
    }
    pendingAnchorRef.current = {
      ...anchor,
      candidates: candidate ? [candidate, ...anchor.candidates.filter((item) => item.uuid !== candidate.uuid || item.blockIndex !== candidate.blockIndex)] : [],
      immediate: false,
    };
    const content = contentRef.current;
    if (!content) return;
    observeAnchorMutations(content);
    if (!anchorObserverRef.current) {
      anchorObserverRef.current = new ResizeObserver(() => {
        const current = pendingAnchorRef.current;
        const scrollContainer = containerRef.current;
        if (!current || !scrollContainer) return;
        if (nearBottomRef.current) {
          stopAnchorTracking();
          return;
        }
        if (anchorStopTimerRef.current !== null) clearTimeout(anchorStopTimerRef.current);
        anchorStopTimerRef.current = setTimeout(stopAnchorTracking, 1000);
        const candidate = firstVisibleTranscriptAnchor(scrollContainer, current.candidates);
        if (candidate) {
          const currentRow = transcriptEntryElement(scrollContainer, candidate.uuid, candidate.blockIndex);
          const movement = currentRow ? currentRow.getBoundingClientRect().top - candidate.top : 0;
          if (Math.abs(movement) > 0.5) {
            scrollContainer.scrollTop += movement;
            anchorCompensationTopRef.current = scrollContainer.scrollTop;
          }
        } else {
          scrollContainer.scrollTop = current.previousScrollTop + (scrollContainer.scrollHeight - current.previousScrollHeight);
          anchorCompensationTopRef.current = scrollContainer.scrollTop;
        }
        pendingAnchorRef.current = {
          ...current,
          candidates: candidate ? [candidate, ...current.candidates.filter((item) => item.uuid !== candidate.uuid || item.blockIndex !== candidate.blockIndex)] : [],
          previousScrollHeight: scrollContainer.scrollHeight,
          previousScrollTop: scrollContainer.scrollTop,
        };
      });
      anchorObserverRef.current.observe(content);
      anchorObserverRef.current.observe(container);
    }
    for (const tracked of anchor.candidates) {
      const row = transcriptEntryElement(container, tracked.uuid, tracked.blockIndex);
      if (row) anchorObserverRef.current.observe(row);
    }
    if (anchorStopTimerRef.current !== null) clearTimeout(anchorStopTimerRef.current);
    anchorStopTimerRef.current = setTimeout(stopAnchorTracking, 1000);
  }, [entries, inherited, observeAnchorMutations, stopAnchorTracking]);

  useEffect(() => stopAnchorTracking, [stopAnchorTracking]);

  // 連続読み込み（Minor #3）: IntersectionObserver は isIntersecting の遷移（enter/exit）でしか
  // 発火しないため、prepend 後もセンチネルが可視のままだと再発火しない（例: ビューポートが広く
  // 1回の prepend では埋まらない場合）。entries 反映・アンカー補正後のレイアウト確定を待って
  // （rAF）センチネルの可視判定を行い、可視かつ hasOlder ならもう一度 loadOlder を呼ぶ。inFlight
  // ガードは loadOlder 内部で行われる。ネットワークエラー時は loadOlder が hasOlderRef/entries を
  // 更新しないため、この effect は entries の変化でしか再発火せず自然に打ち切られる。
  useEffect(() => {
    if (loading || notFound || error) return;
    const raf = requestAnimationFrame(() => {
      if (olderRef.current.inFlight() || !olderRef.current.hasOlder()) return;
      const sentinel = sentinelRef.current;
      const container = containerRef.current;
      if (!sentinel || !container) return;
      const sentinelRect = sentinel.getBoundingClientRect();
      const containerRect = container.getBoundingClientRect();
      const isVisible = sentinelRect.bottom > containerRect.top && sentinelRect.top < containerRect.bottom;
      if (isVisible) void loadOlder();
    });
    return () => cancelAnimationFrame(raf);
  }, [entries, inherited, retryVersion, loading, notFound, error, loadOlder]);

  // コンテンツ高さが後から確定・変化しても（content-visibility の実高さ置換など）最下部粘着中なら追従する。
  const hasEntries = entries.length > 0 || provisional.length > 0;
  useEffect(() => {
    if (loading || notFound || error || !hasEntries) return;
    const container = containerRef.current;
    const content = contentRef.current;
    if (!container || !content) return;
    const observer = new ResizeObserver(() => {
      if (!nearBottomRef.current) return;
      container.scrollTop = container.scrollHeight;
      lastScrollTopRef.current = container.scrollTop;
    });
    observer.observe(content);
    observer.observe(container);
    return () => observer.disconnect();
  }, [loading, notFound, error, hasEntries]);

  // ライブ状態行/回答待ちバナーの出現は「新着」バッジのカウント対象にしない。最下部粘着中のみ追従スクロールする。
  const followKey = followFooter?.map(Number).join('') ?? '';
  useEffect(() => {
    if (followKey.includes('1') && nearBottomRef.current) {
      requestAnimationFrame(() => scrollToBottom('auto'));
    }
  }, [followKey, scrollToBottom]);

  // Kept while the entries are the same: a footer that grows many times a second would otherwise draw hundreds of entries each
  // time (measured: seconds of blocked main thread while an answer streams).
  const days = useMemo(() => renderDays(entries, i18n.language, agentLabel, replyActions, mediaMatches), [entries, i18n.language, agentLabel, replyActions, mediaMatches]);
  const inheritedDays = useMemo(
    () => (showInherited && inherited ? renderDays(inherited, i18n.language, agentLabel, replyActions) : null),
    [showInherited, inherited, i18n.language, agentLabel, replyActions],
  );
  const toggleInherited = () => {
    // The person is reading here: what is unfolded must not throw them to the end.
    nearBottomRef.current = false;
    if (!showInherited) folded?.onOpen?.();
    setShowInherited((shown) => !shown);
  };

  const retryAction = errorAction ?? (onRetry ? <Button size="sm" onClick={onRetry}>{t('windowChat.retry')}</Button> : undefined);
  const showEmpty = entries.length === 0 && provisional.length === 0 && !fork;

  return (
    <div style={{ flex: 1, minHeight: 0, position: 'relative' }}>
      <div
        ref={containerRef}
        className="transcript-bubble transcript-thread transcript-scroll"
        data-loading={loading || undefined}
        role="region"
        aria-label={t('conversation.logLabel')}
        onScroll={handleScroll}
        {...markPresses}
      >
        <div className="transcript-column">
          {loading ? (
            <LoadingState message={loadingMessage} />
          ) : notFound ? (
            <>
              <EmptyState
                title={notFoundTitle ?? t('conversation.notFound')}
                description={notFoundDescription}
                action={notFoundAction ? <div className="chat-state-actions">{notFoundAction}</div> : undefined}
              />
              {provisional.map((message) => (
                <div key={message.key} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 200px' }}>
                  <SendingBubble message={message} />
                </div>
              ))}
              {emptyState}
            </>
          ) : error ? (
            <>
              <EmptyState
                title={errorTitle ?? t('conversation.loadError')}
                description={errorDescription ?? error}
                action={retryAction ? <div className="chat-state-actions">{retryAction}</div> : undefined}
              />
              {provisional.map((message) => (
                <div key={message.key} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 200px' }}>
                  <SendingBubble message={message} />
                </div>
              ))}
              {emptyState}
            </>
          ) : showEmpty ? (
            <>
              <EmptyState
                title={emptyTitle ?? t('conversation.empty')}
                description={emptyDescription}
                action={emptyAction ? <div className="chat-state-actions">{emptyAction}</div> : undefined}
              />
              {emptyState}
            </>
          ) : (
            <div ref={contentRef}>
              <div ref={sentinelRef} style={{ minHeight: 1 }}>
                {paging.loadingOlder && (
                  <div style={{ textAlign: 'center', fontSize: 'var(--font-xs)', color: 'var(--text-dim)', padding: '8px 0 12px' }}>
                    {t('conversation.loadingOlder')}
                  </div>
                )}
              </div>
              {folded && (
                <div className="fork-inherited-toggle">
                  <Button type="button" variant="ghost" size="sm" aria-expanded={showInherited} onClick={toggleInherited}>
                    <Icon name={showInherited ? 'chevron-down' : 'chevron-right'} size={14} />
                    {t(showInherited ? 'fork.hideInherited' : 'fork.showInherited')}
                  </Button>
                </div>
              )}
              {showInherited && folded?.loading && <LoadingState message={t('conversation.loadingOlder')} />}
              {mediaUnsupported && <div className="chat-refusal"><Notice tone="warning">{t('media.agentOutdated')}</Notice></div>}
              {folded?.mediaScope && inheritedDays
                ? <MediaScopeContext value={folded.mediaScope}>{inheritedDays}</MediaScopeContext>
                : inheritedDays}
              {fork?.divider}
              {days}
              {provisional.map((message) => (
                <div key={message.key} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 200px' }}>
                  <SendingBubble message={message} />
                </div>
              ))}
              {footer}
            </div>
          )}
        </div>
      </div>

      {newCount > 0 && (
        <button className="raised-surface"
          type="button"
          onClick={() => scrollToBottom('smooth')}
          style={{
            position: 'absolute',
            bottom: 20,
            left: '50%',
            transform: 'translateX(-50%)',
            display: 'flex',
            alignItems: 'center',
            gap: 6,
            padding: '8px 14px',
            borderRadius: 'var(--radius-full)',
            border: '1px solid var(--accent-a35)',
            background: 'var(--bg-elevated)',
            color: 'var(--accent)',
            fontSize: 'var(--font-sm)',
            fontWeight: 600,
            cursor: 'pointer',
            boxShadow: 'var(--shadow-2)',
          }}
        >
          <Icon name="scroll-to-bottom" size={14} />
          {t('conversation.jumpToLatestWithCount', { count: newCount })}
        </button>
      )}
    </div>
  );
}

function renderDays(entries: TranscriptEntry[], language: string, agentLabel: string, replyActions: TranscriptLogProps['replyActions'], mediaMatches?: ReadonlyMap<string, string>): ReactNode {
  return groupByDay(entries, language).map((day) => (
    <div key={day.key}>
      {day.dateLabel && <DateDivider label={day.dateLabel} />}
      {day.items.map(({ group, prevTimestamp }) => {
        // The last line of the reply the group ends with: what `/fork` takes too.
        const reply = replyActions && [...group.entries].reverse().find((entry) => entry.turnEnd);
        const [first] = group.entries;
        // Small, and with a menu of its own: not under `content-visibility`, which would keep room for it and clip.
        if (first.threadMarks) return <EntryMarks key={first.uuid} ids={first.threadMarks} />;
        const body = first.conversationMessage ? <MessageRow entry={{ ...first, conversationMessage: first.conversationMessage }} />
          : isInserted(first) ? <InsertedRow entry={first} />
            : <BubbleEntry group={group} prevTimestamp={prevTimestamp} agentLabel={agentLabel} mediaMatches={mediaMatches} />;
        return (
          <div key={group.entries[0].uuid} style={{ contentVisibility: 'auto', containIntrinsicSize: 'auto 200px' }}>
            {reply ? <ReplyActions {...replyActions(reply.uuid)}>{body}</ReplyActions> : body}
          </div>
        );
      })}
    </div>
  ));
}

interface DayContainer {
  key: string;
  dateLabel: string | null;
  items: { group: EntryGroup; prevTimestamp: string | null }[];
}

function groupByDay(entries: TranscriptEntry[], language: string): DayContainer[] {
  const groups = groupEntries(entries);
  const days: DayContainer[] = [];
  let currentDateKey: string | null = null;
  groups.forEach((group, i) => {
    const prevGroup = i > 0 ? groups[i - 1] : null;
    const prevTimestamp = prevGroup ? prevGroup.entries[prevGroup.entries.length - 1].timestamp : null;
    const groupDateKey = dateKeyOf(group.entries[0].timestamp);
    const isNewDateContainer = groupDateKey !== null && groupDateKey !== currentDateKey;
    if (groupDateKey !== null) currentDateKey = groupDateKey;

    const last = days[days.length - 1];
    if (!last || isNewDateContainer) {
      days.push({
        key: group.entries[0].uuid,
        dateLabel: isNewDateContainer ? formatDateSeparator(group.entries[0].timestamp!, language) : null,
        items: [{ group, prevTimestamp }],
      });
    } else {
      last.items.push({ group, prevTimestamp });
    }
  });
  return days;
}
