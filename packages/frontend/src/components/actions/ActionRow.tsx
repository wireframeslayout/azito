import { memo, useEffect, useLayoutEffect, useRef, useState } from 'react';
import { useTranslation } from 'react-i18next';
import { callApiWithStatus } from '../../api/contractClient';
import { Button, ChoiceButtons, Spinner, VisibleText } from '../ui';
import type { ActionStore, RowNote } from './actionStore';
import { sameAnswer, type Choice, type Held, type WaitingItem } from './actionTypes';
import type { RowText } from './OpenItemDialog';
import { pressValue } from '../../hooks/usePressGuard';
import { canChoose, chosenDraft, type ListKind, type Row } from './listModel';
import type { SendAnswers } from './useSendAnswers';
import { useActionState } from './useWaitingItems';
import { useNow } from './useNow';

const REASON_CODES = new Set(['changed', 'already_answered', 'withdrawn', 'not_found', 'unreachable', 'failed', 'snapshot_mismatch']);

interface ActionRowProps {
  row: Row;
  mode: ListKind;
  store: ActionStore;
  answers: SendAnswers;
  onOpen: (text: RowText) => void;
}

/**
 * What the returned answer chose, in words: what was chosen here, else the item's choice that sends it, else asked of the hub
 * (also for a closed item). Null while that is not known.
 */
function useAnswerLabel(row: Row, held: Held | undefined, draftLabel: string | undefined): string | null {
  const { t } = useTranslation('workspace');
  const [asked, setAsked] = useState<{ id: string; label: string | null } | null>(null);
  const returned = held?.state === 'returned' ? held : undefined;
  const find = (choices: Choice[]) => choices.find((choice) => sameAnswer(choice.answer, returned?.answer))?.label;
  const known = returned ? draftLabel ?? find(row.item?.choices ?? []) : undefined;
  const ask = returned !== undefined && known === undefined;

  useEffect(() => {
    if (!returned || !ask) return;
    let live = true;
    const settle = (label: string | null) => { if (live) setAsked({ id: returned.id, label }); };
    callApiWithStatus('GET /api/waiting-items/:source/:itemId', { params: { source: returned.source, itemId: returned.itemId } }).then(
      ({ status, body }) => settle(status === 200 ? find((body as { item: WaitingItem }).item.choices) ?? null : null),
      () => settle(null),
    );
    return () => { live = false; };
    // Asked once for each returned answer.
  }, [returned?.id, ask]);

  if (!returned) return null;
  if (known !== undefined) return known;
  if (asked?.id !== returned.id) return null;
  return asked.label ?? t('actions.answerUnknown');
}

function noteText(t: ReturnType<typeof useTranslation<'workspace'>>['t'], note: RowNote): string {
  return note.kind === 'refused' ? t('actions.note.refused', { reason: note.reason }) : t(`actions.note.${note.kind}`);
}

/** The held answer of a row: counting down, or being sent. */
function HeldStatus({ rowKey, held, previous, busy, onCancel }: {
  rowKey: string;
  held: Held;
  previous: boolean;
  busy: boolean;
  onCancel: () => void;
}) {
  const { t } = useTranslation('workspace');
  const now = useNow(held.state === 'held');
  // To the millisecond first: adding and taking away fractions can leave a hair over a whole second.
  const seconds = held.state === 'held' ? Math.ceil(Math.round(held.deadline - now) / 1000) : 0;
  return (
    <div className="action-row-state">
      <Spinner />
      <span>
        {previous && `${t('actions.previous')} `}
        {seconds > 0 ? t('actions.sendingIn', { seconds }) : t('actions.sendingNow')}
      </span>
      {seconds > 0 && (
        <Button size="sm" data-focus data-press={pressValue('cancel', rowKey, held.id)} aria-disabled={busy || undefined} onClick={onCancel}>
          {t('actions.cancel')}
        </Button>
      )}
    </div>
  );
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

function ActionRow({ row, mode, store, answers, onOpen }: ActionRowProps) {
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

  const returned = held?.state === 'returned' ? held : undefined;
  const waiting = held && held.state !== 'returned' ? held : undefined;
  /** Lined up or gone out, and the hub has not shown it yet. */
  const queued = waiting === undefined ? sendingId : undefined;
  const chosen = chosenDraft(draft, held);
  const outdated = mode === 'confirm' && item !== null && chosen !== undefined && chosen.rev !== item.rev && !waiting && !queued;
  const answerLabel = useAnswerLabel(row, held, returned && draft?.holdId === returned.id ? draft.label : undefined);
  // Only an answer the list can show is sent again, and only where no other has been chosen since.
  const resendable = returned !== undefined && item !== null && chosen === undefined && canChoose(item) && item.rev === returned.rev
    && item.choices.some((choice) => sameAnswer(choice.answer, returned.answer));
  // Also `busy`: what is pressed next is disabled until the request is over.
  const focus = useKeptFocus(`${gone}:${held?.state}:${item?.rev}:${busy}:${queued !== undefined}`);

  const select = (choiceId: string | null) => {
    store.setNote(key, null);
    const choice = item!.choices.find((candidate) => candidate.id === choiceId);
    if (!choice) return store.setDraft(key, null);
    // The ID belongs to one answer to one state of the item.
    const same = draft && draft.rev === item!.rev && sameAnswer(draft.answer, choice.answer) && draft.holdId !== returned?.id;
    store.setDraft(key, {
      rev: item!.rev, choiceId: choice.id, answer: choice.answer, label: choice.label,
      holdId: same ? draft.holdId : null, accepted: same ? draft.accepted : false, returned: false,
    });
  };

  // Why it came back and what failed here are two things: neither takes the other's place.
  let came: string | null = null;
  if (returned) {
    const code = returned.reasonCode;
    const reason = code && REASON_CODES.has(code) ? t(`actions.reason.${code}`) : returned.reason ?? t('actions.reason.failed');
    came = [t('actions.returned', { reason }), answerLabel && t('actions.youChose', { answer: answerLabel })].filter(Boolean).join(' ');
  }
  const failure = outdated ? t('actions.note.changed') : note ? noteText(t, note) : null;
  const messages = [came, failure].filter((text): text is string => text !== null);
  const showChoices = mode === 'confirm' && item !== null && canChoose(item);
  const showOpen = mode === 'confirm' && item !== null && !canChoose(item);
  const read = () => onOpen({
    title: row.title,
    choices: item?.choices.map((choice) => choice.label) ?? [],
    messages,
    elsewhere: item !== null && !canChoose(item),
    noScreen: item?.source === 'run_step',
  });
  let status: string | null = null;
  if (gone) status = t(unread ? 'actions.gone.unread' : outcome ? `actions.gone.${outcome}` : 'actions.gone.answered');
  const covered = gone || waiting !== undefined || queued !== undefined;

  return (
    <li ref={focus.ref} tabIndex={-1} onFocus={focus.onFocus} onBlur={focus.onBlur}
      className={['action-row', covered && 'is-covered-row', messages.length > 0 && 'has-message'].filter(Boolean).join(' ')}
    >
      <div className="action-row-text">
        <button type="button" className="action-row-read" data-press={pressValue('title', key, item?.rev, held?.id)} onClick={read}>
          <span className="action-row-title" title={row.title}>
            {row.context && <span className="action-row-context"><VisibleText text={row.context} oneLine /></span>}
            <VisibleText text={row.title} oneLine />
          </span>
        </button>
        {!gone && messages.map((text) => <p key={text} className="action-row-message" title={text}><VisibleText text={text} oneLine /></p>)}
      </div>
      {/* The choices stay, unseen, under what covers them: the row does not change its height. */}
      <div className="action-row-answer">
        <div className={covered ? 'action-row-controls is-covered' : 'action-row-controls'} inert={covered}>
          {returned && (
            <>
              <Button size="sm" data-focus data-press={pressValue('resend', key, returned.id, item?.rev)} aria-disabled={busy || !resendable || undefined}
                onClick={() => { if (!busy && resendable) void answers.resend(key); }}
              >
                {t('actions.resend')}
              </Button>
              <Button size="sm" data-press={pressValue('dismiss', key, returned.id)} aria-disabled={busy || undefined} onClick={() => void answers.dismiss(key)}>
                {t('actions.dismiss')}
              </Button>
            </>
          )}
          {showChoices && (!returned || !resendable) && (
            <ChoiceButtons
              options={item.choices}
              value={chosen && !outdated ? chosen.choiceId : null}
              onChange={select}
              disabled={busy}
              ariaLabel={t('actions.choicesFor', { title: row.title })}
              recommendedLabel={t('actions.recommended')}
              renderLabel={(label) => <VisibleText text={label} oneLine />}
              pressValue={(id) => pressValue('choice', key, item.rev, id, item.choices.find((choice) => choice.id === id)!.answer)}
            />
          )}
          {showOpen && <Button size="sm" data-focus data-press={pressValue('open', key, item.rev)} onClick={read}>{t('actions.open')}</Button>}
        </div>
        {!gone && waiting && (
          <div>
            <HeldStatus
              rowKey={key}
              held={waiting}
              previous={draft !== undefined && draft.holdId !== waiting.id}
              busy={acting}
              onCancel={() => { if (!acting) void answers.cancel([key]); }}
            />
          </div>
        )}
        {!gone && queued && (
          <div>
            <div className="action-row-state">
              <span>{t('actions.queued')}</span>
              {/* The same value as the held one's: it stays the same button when the hub shows the answer. */}
              <Button size="sm" data-focus data-press={pressValue('cancel', key, queued)} aria-disabled={acting || undefined}
                onClick={() => { if (!acting) void answers.cancel([key]); }}
              >
                {t('actions.cancel')}
              </Button>
            </div>
          </div>
        )}
        {status && <div><div className="action-row-state"><span>{status}</span></div></div>}
      </div>
    </li>
  );
}

export default memo(ActionRow);
