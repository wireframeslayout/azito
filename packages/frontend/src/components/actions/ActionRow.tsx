import { memo, useId, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { pressValue } from '../../hooks/usePressGuard';
import i18n from '../../i18n';
import { readBatchReason } from '../threads/workflow/reasonText';
import { Button, ChoiceButtons, VisibleText } from '../ui';
import type { ActionStore } from './actionStore';
import { choiceLabel } from './actionTypes';
import { hasComment, isBlankNote, splitAnswer } from './draftAnswer';
import HeldStatus from './HeldStatus';
import { noteText, returnedText } from './messages';
import { canChoose, canComment, canResend, chosenDraft, type ListKind, type Row } from './listModel';
import { useIsCurrentRow, type RowCursor } from './rowCursor';
import { rowIntent } from './rowKeys';
import RowComment from './RowComment';
import { useAnswerLabel } from './useAnswerLabel';
import { rowOfKey } from './useListKeys';
import type { SendAnswers } from './useSendAnswers';
import { useActionState } from './useWaitingItems';

interface ActionRowProps {
  row: Row;
  mode: ListKind;
  store: ActionStore;
  answers: SendAnswers;
  onOpen: (key: string) => void;
  cursor: RowCursor;
  /** The heading of the row's group, to name the row with. */
  groupNameId: string;
}

/** Why a sub-thread of a batch waits, in one sentence; what this version does not know is shown as written. */
function shortReason(reason: string): string {
  const { main, quoted } = readBatchReason(reason);
  return main === null ? quoted : i18n.t(`workspace:workflow.batch.reason.${main}`);
}

/** Keeps the keyboard in the row when what had the focus was replaced. */
function useKeptFocus(shape: string) {
  const ref = useRef<HTMLLIElement>(null);
  const hadFocus = useRef(false);
  useLayoutEffect(() => {
    const element = ref.current!;
    if (!hadFocus.current || element.contains(document.activeElement) || document.activeElement !== document.body) return;
    const next = element.querySelector<HTMLElement>('.action-row-answer > :not(.is-covered) :is([aria-pressed="true"], [data-focus]):not(:disabled)')
      ?? element.querySelector<HTMLElement>('.action-row-answer > :not(.is-covered) button:not(:disabled)');
    (next ?? element).focus();
  }, [shape]);
  return {
    ref,
    onFocus: () => { hadFocus.current = true; },
    onBlur: (event: React.FocusEvent) => {
      // A control that is being taken away blurs to nothing: the row still counts as having had the focus.
      if (event.relatedTarget && !ref.current!.contains(event.relatedTarget)) hadFocus.current = false;
    },
  };
}

function ActionRow({ row, mode, store, answers, onOpen, cursor, groupNameId }: ActionRowProps) {
  const { t } = useTranslation('workspace');
  const { key, item, gone } = row;
  const draft = useActionState(store, (state) => state.drafts[key]);
  const held = useActionState(store, (state) => state.held[key]);
  const note = useActionState(store, (state) => state.notes[key]);
  const sendingId = useActionState(store, (state) => state.sending[key]);
  const acting = useActionState(store, (state) => state.acting[key] === true);
  const busy = sendingId !== undefined || acting;
  const outcome = useActionState(store, (state) => state.outcomes[key]);
  const unread = useActionState(store, (state) => item !== null && (state.list?.unavailable.includes(item.source) ?? false));
  const current = useIsCurrentRow(cursor, key);
  const [noteOpen, setNoteOpen] = useState(false);
  /** The user just opened the field: it takes the focus once. */
  const wantsFocus = useRef(false);
  const titleId = useId();
  const stateId = useId();

  const returned = held?.state === 'returned' ? held : undefined;
  const waiting = held && held.state !== 'returned' ? held : undefined;
  /** Lined up or gone out, and the hub has not shown it yet. */
  const queued = waiting === undefined ? sendingId : undefined;
  const chosen = chosenDraft(draft, held);
  const outdated = mode === 'confirm' && item !== null && chosen !== undefined && !isBlankNote(chosen) && chosen.rev !== item.rev
    && !waiting && !queued;
  const { answer: answerLabel, title: askedTitle } = useAnswerLabel(row, held, returned && draft?.holdId === returned.id ? draft : undefined);
  const title = askedTitle ?? row.title;
  const resendable = canResend(item, draft, held);
  // Also `busy`: what is pressed next is disabled until the request is over.
  const focus = useKeptFocus(`${gone}:${held?.state}:${item?.rev}:${busy}:${queued !== undefined}`);

  // Why it came back and what failed here are two things: neither takes the other's place.
  let came: string | null = null;
  if (returned) came = [returnedText(t, returned), answerLabel && t('actions.youChose', { answer: answerLabel })].filter(Boolean).join(' ');
  const failure = outdated ? t('actions.note.changed') : note ? noteText(t, note) : null;
  const messages = [came, failure].filter((text): text is string => text !== null);
  const showChoices = mode === 'confirm' && item !== null && canChoose(item);
  const showOpen = mode === 'confirm' && item !== null && !canChoose(item);
  const read = () => onOpen(key);
  let status: string | null = null;
  if (gone) status = t(unread ? 'actions.gone.unread' : outcome ? `actions.gone.${outcome}` : 'actions.gone.answered');
  const covered = gone || waiting !== undefined || queued !== undefined;

  const writable = mode === 'confirm' && item !== null && canComment(item);
  /** The note can be written now: not while the answer is on its way. */
  const editable = writable && !covered && !acting;
  // Where this browser kept nothing of an answer that came back, its note is the hub's.
  const comment = draft ? draft.comment : returned && splitAnswer(returned.answer!).comment;
  const commentShown = mode === 'confirm' && !gone && item !== null && item.commentable !== null && (Boolean(comment) || (noteOpen && editable));
  const noteOnly = item?.commentable === 'alone' && chosen !== undefined && chosen.choiceId === null && hasComment(chosen.comment) && !outdated;
  // An empty field that went away is not open any more: it must not come back and take the focus.
  if (noteOpen && !editable && !comment) setNoteOpen(false);
  useLayoutEffect(() => {
    if (!wantsFocus.current) return;
    wantsFocus.current = false;
    focus.ref.current!.querySelector('textarea')?.focus();
  }, [noteOpen]);

  const openComment = () => {
    const field = focus.ref.current!.querySelector('textarea');
    if (field) field.focus();
    else if (editable && !busy) {
      wantsFocus.current = true;
      setNoteOpen(true);
    }
  };
  const leaveComment = () => {
    focus.ref.current!.focus();
    if (!hasComment(comment)) setNoteOpen(false);
  };
  const onKeyDown = (event: React.KeyboardEvent<HTMLLIElement>) => {
    if (rowOfKey(event) !== event.currentTarget) return;
    const intent = rowIntent(event.nativeEvent);
    // On a button in the row, Enter is that button's.
    if (intent?.type === 'open' && event.target === event.currentTarget) {
      event.preventDefault();
      read();
    } else if (intent?.type === 'comment' && writable) {
      event.preventDefault();
      openComment();
    }
  };

  const onBlur = (event: React.FocusEvent<HTMLLIElement>) => {
    focus.onBlur(event);
    // Said of a key that was pressed on the row: over once the row is left.
    if (note?.kind === 'openToAnswer' && !event.currentTarget.contains(event.relatedTarget)) store.setNote(key, null);
  };

  let said = '';
  if (status) said = status;
  else if (waiting || queued) said = t('actions.row.sending');
  else if (noteOnly) said = t('actions.comment.only');
  // An answer written in the detail has no name to tell.
  else if (chosen && chosen.choiceId && !outdated) said = t('actions.row.chosen', { answer: choiceLabel(chosen) });
  else if (showOpen) said = t('actions.row.openOnly');
  else if (showChoices) said = t('actions.row.none');

  return (
    <li ref={focus.ref} data-row={key} tabIndex={current ? 0 : -1} aria-labelledby={`${titleId} ${stateId} ${groupNameId}`}
      onFocus={() => { focus.onFocus(); cursor.set(key); }} onBlur={onBlur} onKeyDown={onKeyDown}
      className={['action-row', covered && 'is-covered-row', messages.length > 0 && 'has-message'].filter(Boolean).join(' ')}
    >
      <div className="action-row-text">
        <button type="button" className="action-row-read" data-press={pressValue('title', key, item?.rev, held?.id)} onClick={read}>
          <span id={titleId} className="action-row-title" title={title}>
            {row.context && <span className="action-row-context"><VisibleText text={row.context} oneLine /></span>}
            <VisibleText text={title} oneLine />
            {item?.subject !== undefined && <> <span className="action-row-subject"><VisibleText text={item.subject} oneLine /></span></>}
            {item?.reason !== undefined && <> <span className="action-row-subject"><VisibleText text={shortReason(item.reason)} oneLine /></span></>}
          </span>
        </button>
        {!gone && messages.map((text) => <p key={text} className="action-row-message" title={text}><VisibleText text={text} oneLine /></p>)}
      </div>
      <span id={stateId} className="sr-only">{said}</span>
      {/* The choices stay, unseen, under what covers them: the row does not change its height. */}
      <div className="action-row-answer">
        <div className={covered ? 'action-row-controls is-covered' : 'action-row-controls'} inert={covered}>
          {returned && (
            <>
              {/* A to-do is said done again from its detail, where what changed is shown. */}
              {mode === 'confirm' && (
                <Button size="sm" data-focus data-press={pressValue('resend', key, returned.id, item?.rev)} aria-disabled={busy || !resendable || undefined}
                  onClick={() => { if (!busy && resendable) void answers.resend(key); }}
                >
                  {t('actions.resend')}
                </Button>
              )}
              <Button size="sm" data-press={pressValue('dismiss', key, returned.id)} aria-disabled={busy || undefined} onClick={() => void answers.dismiss(key)}>
                {t('actions.dismiss')}
              </Button>
            </>
          )}
          {showChoices && (!returned || !resendable) && (
            <ChoiceButtons
              options={item.choices.map((choice) => ({ ...choice, label: choiceLabel(choice) }))}
              value={chosen && !outdated ? chosen.choiceId : null}
              onChange={(choiceId) => store.choose(item, choiceId)}
              disabled={busy}
              ariaLabel={t('actions.choicesFor', { title })}
              recommendedLabel={t('actions.recommended')}
              renderLabel={(label) => <VisibleText text={label} oneLine />}
              pressValue={(id) => pressValue('choice', key, item.rev, id, item.choices.find((choice) => choice.id === id)!.answer)}
            />
          )}
          {showOpen && <Button size="sm" data-focus data-press={pressValue('open', key, item.rev)} onClick={read}>{t('actions.open')}</Button>}
          {writable && (
            <Button size="sm" variant="ghost" data-press={pressValue('note', key, item.rev)} aria-label={t('actions.comment.open', { title })}
              aria-expanded={commentShown} disabled={busy} onClick={openComment}
            >
              {t('actions.comment.button')}
            </Button>
          )}
        </div>
        {!gone && waiting && (
          <div>
            <HeldStatus
              rowKey={key}
              held={waiting}
              previous={draft !== undefined && draft.holdId !== waiting.id}
              busy={acting}
              onCancel={() => { if (!acting) answers.cancelInPlace(key); }}
            />
          </div>
        )}
        {!gone && queued && (
          <div>
            <div className="action-row-state">
              <span>{t('actions.queued')}</span>
              {/* The same value as the held one's: it stays the same button when the hub shows the answer. */}
              <Button size="sm" data-focus data-press={pressValue('cancel', key, queued)} aria-disabled={acting || undefined}
                onClick={() => { if (!acting) answers.cancelInPlace(key); }}
              >
                {t('actions.cancel')}
              </Button>
            </div>
          </div>
        )}
        {status && <div><div className="action-row-state"><span>{status}</span></div></div>}
      </div>
      {/* Not under the cover: the field, and the place of the caret, stay while the answer is on its way. */}
      {commentShown && (
        <RowComment
          label={t('actions.comment.label', { title })}
          value={comment ?? ''}
          readOnly={!editable}
          hint={noteOnly ? t('actions.comment.only') : null}
          onRebind={writable && outdated && chosen.choiceId === null ? () => store.rebindComment(item) : undefined}
          onChange={(text) => store.writeComment(item, text)}
          // A field being written in stays, however much of it is erased.
          onFocus={() => setNoteOpen(true)}
          onLeft={() => store.leaveComment(item)}
          onLeave={leaveComment}
        />
      )}
    </li>
  );
}

export default memo(ActionRow);
