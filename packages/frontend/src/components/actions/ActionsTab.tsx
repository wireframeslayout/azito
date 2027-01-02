import { useCallback, useEffect, useId, useLayoutEffect, useMemo, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { useHeldStill } from '../../hooks/useHeldStill';
import { useKeptPlaces } from '../../hooks/useKeptPlaces';
import { usePressGuard } from '../../hooks/usePressGuard';
import ReadScopeGate from '../ReadScopeGate';
import { commandKeyLabel } from '../../lib/platformKeys';
import { Button, EmptyState, KeyHints, Notice, SegmentedToggle } from '../ui';
import ActionGroup from './ActionGroup';
import ActionListNotices, { UnavailableNotice } from './ActionListNotices';
import ClosedActions from './ClosedActions';
import { itemKey, type WaitingRead } from './actionTypes';
import DetailPane from './detail/DetailPane';
import { restoreScroll } from './restoreScroll';
import { useDetailSelection } from './detail/useDetailSelection';
import { buildGroups, isSelected, nextKey, type ListKind } from './listModel';
import { createRowCursor } from './rowCursor';
import { keepRow } from './rowFocus';
import SendBar from './SendBar';
import { useListKeys } from './useListKeys';
import { useLoadPhase } from './useLoadPhase';
import { useRecommend } from './useRecommend';
import { useSendAnswers } from './useSendAnswers';
import { useSteadyNotice } from './useSteadyNotice';
import { useActionState, useActionStore } from './useWaitingItems';
import { countWaiting, inThread } from './waitingCount';
import './actions.css';
import './detail/detail.css';

interface ActionsTabProps {
  /** Only what is of this thread and its sub-threads. */
  threadId?: number;
  /** Whether its tab is the one on screen. */
  isVisible: boolean;
  /** Told whether an item covers the list: it has a "back" of its own, and a narrow screen draws no other. */
  onCover?: (covering: boolean) => void;
  /** One kind only, with no heading and no way to the others: a tab inside a thread. */
  only?: ListKind;
}

export default function ActionsTab(props: ActionsTabProps) {
  // What waits to be decided is for those who may operate: a `read` device is told so, and nothing is asked for.
  return (
    <ReadScopeGate>
      <Actions {...props} />
    </ReadScopeGate>
  );
}

/** Before there is a list: nothing at first, then the shape of rows, then why there is none. */
function Waiting({ error, onRetry }: { error: string | null; onRetry: () => void }) {
  const { t } = useTranslation('workspace');
  const [attempt, setAttempt] = useState(0);
  const phase = useLoadPhase(true, attempt);
  const retry = () => {
    setAttempt((count) => count + 1);
    onRetry();
  };
  if (error !== null || phase === 'slow') {
    return (
      <div role="alert">
        <EmptyState title={t('actions.loadFailed')} description={error ?? t('actions.noAnswer')} action={<Button onClick={retry}>{t('actions.retry')}</Button>} />
      </div>
    );
  }
  if (phase === 'blank') return null;
  return (
    <div className="action-skeleton" role="status">
      <span className="sr-only">{t('actions.loading')}</span>
      {Array.from({ length: 6 }, (_, index) => <div key={index} className="action-skeleton-row" aria-hidden="true"><span /><span /></div>)}
    </div>
  );
}

function Announcer({ isVisible }: { isVisible: boolean }) {
  const { t } = useTranslation('workspace');
  const store = useActionStore();
  const announcement = useActionState(store, (state) => state.announcement);
  const [joined, setJoined] = useState<number | null>(null);
  useEffect(() => {
    if (!isVisible) return undefined;
    const { id, leave } = store.joinAnnouncers();
    setJoined(id);
    return leave;
  }, [store, isVisible]);
  const speaks = useActionState(store, (state) => joined !== null && state.announcer === joined);
  // What was said before it was this one's turn is not said again.
  const heard = useRef(0);
  if (!speaks) heard.current = announcement?.seq ?? 0;
  return (
    <div className="sr-only" aria-live="polite">
      {/* Made anew each time, so that the same words are said again. */}
      {speaks && announcement && announcement.seq > heard.current && (
        <span key={announcement.seq}>
          {t(`actions.announce.${announcement.key}`, { count: announcement.count, failed: announcement.failed, name: announcement.name })}
        </span>
      )}
    </div>
  );
}

function Actions({ threadId, isVisible, onCover, only }: ActionsTabProps) {
  const store = useActionStore();
  const list = useActionState(store, (state) => state.list);
  const error = useActionState(store, (state) => state.error);
  return (
    <div className="actions-tab">
      {list
        ? <ActionList list={list} threadId={threadId} isVisible={isVisible} onCover={onCover} only={only} />
        : <Waiting error={error} onRetry={() => store.reread()} />}
      <Announcer isVisible={isVisible} />
    </div>
  );
}

/** An answer whose item is no longer listed belongs to no thread: a tab of one leaves it to the screen. */
const NO_HELD = {};

function ActionList({ list, threadId, isVisible, onCover, only }: ActionsTabProps & { list: WaitingRead }) {
  const { t } = useTranslation('workspace');
  const store = useActionStore();
  const answers = useSendAnswers(store);
  const drafts = useActionState(store, (state) => state.drafts);
  const held = useActionState(store, (state) => state.held);
  const sending = useActionState(store, (state) => state.sending);
  // Read by what is chosen as recommended.
  useActionState(store, (state) => state.acting);
  const [cursor] = useState(createRowCursor);
  const cautionId = useId();
  const [view, setView] = useState<ListKind | 'closed'>(only ?? 'confirm');
  const mode: ListKind = view === 'closed' ? 'confirm' : view;
  const [closed, setClosed] = useState<ReadonlySet<string>>(() => new Set());
  const { still, handlers } = useHeldStill();
  const scroll = useRef<HTMLDivElement>(null);
  const top = useRef<HTMLDivElement>(null);
  const split = useRef<HTMLDivElement>(null);
  const [finished, setFinished] = useState(false);
  // An item the history names is shown only while it is listed here: a number may mean another one by now.
  const restore = useCallback((key: string, kind: string) => {
    const item = list.items.find((candidate) => itemKey(candidate) === key && candidate.kind === kind && inThread(candidate, threadId)
      && (only === undefined || candidate.kind === only));
    if (!item) {
      setFinished(list.unavailable.length === 0 && list.total <= list.items.length);
      return false;
    }
    setView(item.kind);
    return true;
  }, [list, threadId, only]);
  // As the history names it: each list on screen its own, so that "back" is of one of them.
  const listName = [only ? 'thread-actions' : 'actions', threadId, only].filter((part) => part !== undefined).join(':');
  const selection = useDetailSelection(store, split, { list: listName, isVisible, restore });
  // A list that is put away forgets how far down it was: that is kept here, for whichever of its parts scrolls.
  const places = useRef(new Map<Element, number>());
  useLayoutEffect(() => (selection.covering ? undefined : restoreScroll([...places.current])), [selection.covering]);
  // The callback is made anew at every render. A list that goes away covers nothing.
  useLayoutEffect(() => {
    onCover?.(selection.covering);
    return () => onCover?.(false);
  }, [selection.covering]);
  const unavailable = useSteadyNotice(list.unavailable.join(','), scroll, top, still);
  const guard = usePressGuard(useCallback((key: string) => {
    const kind = mode === 'todo' ? 'pressAgain' : 'pressedChanged';
    store.setNote(key, { kind });
    store.announce(kind, 1);
  }, [store, mode]));

  // The same row objects until what is read (or the language of the titles) changes: choosing an answer then redraws that row only.
  const groups = useMemo(() => buildGroups(list.items, only ? NO_HELD : held, threadId, mode), [list, held, threadId, mode, only, t]);
  const rows = groups.flatMap((group) => group.rows);
  const selected = rows.filter((row) => row.item !== null && !sending[row.key] && isSelected(row.item, drafts[row.key], held[row.key])).map((row) => row.key);
  const pending = rows.filter((row) => sending[row.key] || (held[row.key] && held[row.key].state !== 'returned')).map((row) => row.key);
  const shown = useKeptPlaces(groups, still || selected.length > 0 || pending.length > 0, `${mode}:${threadId}`);

  const recommend = useRecommend(store, rows, `${mode}:${threadId}`);
  const recommendButton = useRef<HTMLButtonElement>(null);
  /** The notice goes away with the button that was pressed: the keyboard goes to the row it is on. */
  const backToList = () => {
    const row = scroll.current!.querySelector<HTMLElement>(`ul:not([hidden]) > li[data-row="${cursor.get()}"]`);
    (row ?? recommendButton.current)?.focus({ preventScroll: true });
  };
  const onKeyDown = useListKeys({ rows, mode, selected, store, answers });
  // The rows the arrows go through, as they are drawn now.
  const order = shown.filter((group) => !closed.has(group.id)).flatMap((group) => group.rows.map((row) => row.key));
  const previousOrder = useRef(order);
  useLayoutEffect(() => {
    cursor.set(keepRow(previousOrder.current, order, cursor.get()));
    previousOrder.current = order;
  });

  const partial = list.unavailable.length > 0 || list.total > list.items.length;
  // What could not be read is not counted as nothing.
  const label = (kind: ListKind) => {
    const count = countWaiting(list.items, kind, threadId);
    return count === 0 && partial ? t(`actions.kind.${kind}Unknown`) : t(`actions.kind.${kind}`, { count });
  };
  const toggle = (id: string) => setClosed((current) => {
    const next = new Set(current);
    if (!next.delete(id)) next.add(id);
    return next;
  });

  const keyHints: [string, 'move' | 'pick' | 'note' | 'open' | 'send' | 'back'][] = mode === 'confirm'
    ? [['↑ ↓', 'move'], ['1–6', 'pick'], ['N', 'note'], ['Enter', 'open'], [commandKeyLabel('Enter'), 'send'], ['Esc', 'back']]
    : [['↑ ↓', 'move'], ['Enter', 'open'], ['Esc', 'back']];

  const showView = (next: ListKind | 'closed') => {
    setView(next);
    selection.reset();
  };

  // What another screen asked for is opened once it is listed, or said to be over.
  const openRequest = useActionState(store, (state) => state.openRequest);
  const listSeq = useActionState(store, (state) => state.listSeq);
  useEffect(() => {
    if (!openRequest || openRequest.threadId !== threadId || openRequest.list !== only) return;
    // Asked of the screen, it is a confirmation whichever kind its list was left on.
    const kind = only ?? 'confirm';
    const listed = list.items.some((item) => item.kind === kind && itemKey(item) === openRequest.key && inThread(item, threadId));
    if (!listed && !openRequest.unlisted && listSeq < openRequest.read) return;
    store.takeOpenRequest();
    // A list that is not all there is says nothing about what it does not hold: the detail will.
    const complete = list.unavailable.length === 0 && list.total <= list.items.length;
    const over = !listed && complete && !openRequest.unlisted;
    setFinished(over);
    if (over) return;
    setView(kind);
    selection.open(openRequest.key);
  }, [openRequest, listSeq, list, store, threadId, only, selection]);

  // Where the item of the detail stood when it was last listed: what comes after it, once it is gone.
  const listOrder = useRef<string[]>([]);
  const drawnOrder = groups.length > 0 ? shown.flatMap((group) => group.rows.map((row) => row.key)) : [];
  if (selection.shown !== null && drawnOrder.includes(selection.shown)) listOrder.current = drawnOrder;
  const waitingKeys = new Set(rows.filter((row) => !row.gone && !pending.includes(row.key)).map((row) => row.key));
  const next = selection.shown === null ? null : nextKey(listOrder.current, selection.shown, waitingKeys);

  // A tab inside a thread takes the keyboard where no row is left to give it to: it has no switch.
  return (
    <div ref={split} className="actions-split" tabIndex={only && -1} data-wide={(selection.wide && view !== 'closed') || undefined}>
      <div className="actions-list" hidden={selection.covering}
        onScrollCapture={(event) => { places.current.set(event.target as Element, (event.target as Element).scrollTop); }}
      >
        {/* A tab inside a thread is named by its tab. */}
        {only !== 'todo' && (
          <header className="actions-head">
            {!only && (
              <>
                <h2>{threadId === undefined ? t('actions.title') : t('actions.titleOf', { id: threadId })}</h2>
                <SegmentedToggle
                  ariaLabel={t('actions.kind.label')}
                  value={view}
                  onChange={showView}
                  options={[{ value: 'confirm', label: label('confirm') }, { value: 'todo', label: label('todo') }, { value: 'closed', label: t('actions.kind.closed') }]}
                />
              </>
            )}
            {view === 'confirm' && (
              <div className="action-recommend">
                <span id={cautionId} className="action-recommend-caution">{t('actions.recommend.caution')}</span>
                <Button ref={recommendButton} size="sm" aria-describedby={cautionId} aria-disabled={recommend.available === 0 || undefined} onClick={recommend.apply}>
                  {t('actions.recommend.button')}
                </Button>
              </div>
            )}
          </header>
        )}
        {finished && (
          <Notice tone="info" action={<Button size="sm" onClick={() => setFinished(false)}>{t('common:actions.close')}</Button>}>
            {t('actions.alreadyOver')}
          </Notice>
        )}
        {view === 'closed' && <ClosedActions threadId={threadId} visible={selection.visible} />}
        {/* Hidden, not taken away: the place in the list is kept. */}
        <div className="action-open" hidden={view === 'closed'}>
          <div className="action-keys">
            <KeyHints label={t('actions.keys.label')} items={keyHints.map(([keys, name]) => ({ keys, label: t(`actions.keys.${name}`) }))} />
          </div>
          <div ref={top} className="action-unavailable">{unavailable && <UnavailableNotice sources={unavailable} />}</div>
          <div className="actions-press" {...guard.handlers}>
            <div ref={scroll} className="actions-scroll" {...handlers} onKeyDown={onKeyDown}
              onFocusCapture={(event) => {
                const row = (event.target as HTMLElement).closest<HTMLElement>('li[data-row]');
                if (row) selection.follow(row.dataset.row!);
              }}
            >
              {shown.length === 0 && !partial && <EmptyState title={t(mode === 'confirm' ? 'actions.empty' : 'actions.emptyTodo')} />}
              {shown.map((group) => (
                <ActionGroup key={group.id} group={group} mode={mode} open={!closed.has(group.id)} onToggle={toggle}
                  store={store} answers={answers} onOpen={selection.open} cursor={cursor}
                />
              ))}
            </div>
            <ActionListNotices store={store} recommended={recommend.result} onUndo={() => { recommend.undo(); backToList(); }}
              onClose={() => { recommend.close(); backToList(); }}
            />
            {mode === 'confirm' && <SendBar store={store} answers={answers} selected={selected} held={pending} guard={guard} />}
          </div>
        </div>
      </div>
      {selection.shown !== null && (selection.wide || selection.covering) && (
        <DetailPane key={selection.shown} itemKey={selection.shown} store={store} answers={answers} selection={selection} next={next} />
      )}
      {view !== 'closed' && selection.wide && selection.shown === null && <p className="action-detail is-empty">{t('actions.detail.none')}</p>}
    </div>
  );
}
