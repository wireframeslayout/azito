import { useCallback, useEffect, useLayoutEffect, useRef, useState, type KeyboardEvent } from 'react';
import { useTranslation } from 'react-i18next';
import { useCrossProjectNavigation } from '../../../hooks/useCrossProjectNavigation';
import { usePressedTarget } from '../../../hooks/usePressedTarget';
import { pressValue, usePressGuard } from '../../../hooks/usePressGuard';
import { useToastClearance } from '../../../hooks/useToastClearance';
import { isEditableTarget } from '../../../lib/hotkeys/editable';
import { isImeKey } from '../../../lib/ime';
import { itemNoticeKey } from '../../../lib/noticeKeys';
import { isKeyboardOpen } from '../../../lib/softKeyboard';
import { watchItem } from '../../../lib/watchedChats';
import '../../chat/chat.css';
import '../../transcript/transcript.css';
import { Button, FormTextarea, Notice, Spinner } from '../../ui';
import { hasOpenOverlay } from '../../ui/overlayLogic';
import type { ActionStore } from '../actionStore';
import { choiceLabel, itemKey, sameAnswer, type Answer } from '../actionTypes';
import { draftOfAnswer, hasComment, holdsPart, splitAnswer } from '../draftAnswer';
import HeldStatus from '../HeldStatus';
import { noteText, returnedText, writtenText } from '../messages';
import RowComment from '../RowComment';
import type { SendAnswers } from '../useSendAnswers';
import { useActionState } from '../useWaitingItems';
import DetailHeader from './DetailHeader';
import KeptText from './KeptText';
import { kindOf } from './detailKinds';
import type { DetailProps } from './kindTypes';
import { sendDetail } from './sendDetail';
import { useBandClearance } from './useBandClearance';
import { useConversationRef } from './useConversationRef';
import { useItemDetail } from './useItemDetail';
import type { useDetailSelection } from './useDetailSelection';
import './detail.css';

interface DetailPaneProps {
  itemKey: string;
  store: ActionStore;
  answers: SendAnswers;
  selection: ReturnType<typeof useDetailSelection>;
  /** The item to go on to once this one is gone; null where none waits. */
  next: string | null;
}

export default function DetailPane({ itemKey: key, store, answers, selection, next }: DetailPaneProps) {
  const { t } = useTranslation('workspace');
  const { request, visible } = selection;
  useItemDetail(store, key, visible);
  const entry = useActionState(store, (state) => state.details[key]);
  const listed = useActionState(store, (state) => state.list?.items.find((candidate) => itemKey(candidate) === key));
  const error = useActionState(store, (state) => state.detailErrors[key]);
  const saved = useActionState(store, (state) => state.drafts[key]);
  const left = useActionState(store, (state) => state.left[key]);
  const held = useActionState(store, (state) => state.held[key]);
  const note = useActionState(store, (state) => state.notes[key]);
  const outcome = useActionState(store, (state) => state.outcomes[key]);
  const sending = useActionState(store, (state) => state.sending[key]);
  const acting = useActionState(store, (state) => state.acting[key] === true);
  const read = entry?.read ?? null;
  const item = read?.item ?? listed;
  const opened = useActionState(store, () => item !== undefined && store.isOpened(key, listed?.rev ?? item.rev));
  const [verifying, setVerifying] = useState(false);
  /** A press being handled: a second one must not write over what the first is sending. */
  const submitting = useRef(false);
  const conversation = useConversationRef(item?.sessionId ?? null, visible);
  const { openChat } = useCrossProjectNavigation();
  const heading = useRef<HTMLHeadingElement>(null);
  /** What last had the keyboard below the content, where the buttons give way to one another. */
  const focused = useRef<Element | null>(null);
  useLayoutEffect(() => {
    if (!focused.current || focused.current.isConnected) return;
    focused.current = null;
    // Not to what took the button's place: the next press of the key would take the answer back.
    if (document.activeElement === document.body) heading.current!.focus({ preventScroll: true });
  });
  const pressed = usePressedTarget();
  // A button that stays where it is while what it stands for is read anew is not the one that was pressed.
  const guard = usePressGuard(useCallback(() => {
    // A to-do has nothing to choose again.
    const kind = item?.kind === 'todo' ? 'pressAgain' : 'pressedChanged';
    store.setNote(key, { kind });
    store.announce(kind, 1);
  }, [store, key, item?.kind]));

  const titled = item !== undefined;
  const asked = request?.key === key ? request.seq : undefined;
  useEffect(() => {
    if (asked !== undefined && titled) heading.current?.focus({ preventScroll: true });
  }, [asked, titled]);

  // After the content is drawn: what is opened is what has been on screen.
  const { ready } = request?.key === key ? request : { ready: false };
  const current = read !== null && listed !== undefined && read.item.rev === listed.rev;
  useEffect(() => {
    if (!ready || !visible || !current || entry!.closed) return;
    store.markOpened(key);
    selection.opened();
  }, [ready, visible, current, entry, store, key, selection]);

  // While it is on screen, no notice tells of what is open here.
  const section = useRef<HTMLElement>(null);
  const shownKey = item && entry?.closed !== true ? itemNoticeKey(item) : null;
  useEffect(() => (shownKey === null ? undefined : watchItem(shownKey, section.current!)), [shownKey]);
  const send = useRef<HTMLDivElement>(null);
  useToastClearance(send, visible);
  // The band is there once the item is read, and goes with it.
  useBandClearance(section, send, read !== null && entry?.closed !== true);

  const onKeyDown = (event: KeyboardEvent) => {
    if (event.key !== 'Escape' || event.defaultPrevented || isImeKey(event.nativeEvent) || hasOpenOverlay()) return;
    event.preventDefault();
    event.stopPropagation();
    // Out of a field first, to the heading; from there to the row.
    if (isEditableTarget(event.target as HTMLElement)) heading.current!.focus({ preventScroll: true });
    else selection.back();
  };

  const onBack = selection.wide ? undefined : selection.back;
  const retry = () => void selection.load(key);
  const gone = entry?.closed === true;
  const kind = item ? kindOf(item.source) : null;
  const fixed = item ? kind?.fixedAnswer?.(item) ?? null : null;
  const returned = held?.state === 'returned' ? held : undefined;
  const draft = item ? saved ?? (returned && draftOfAnswer(item, returned.rev, returned.answer!)) ?? undefined : undefined;
  const answer = draft?.answer ?? null;
  const outdated = item !== undefined && draft !== undefined && draft.rev !== item.rev;
  const waiting = held && held.state !== 'returned' ? held : undefined;
  const busy = sending !== undefined || acting || verifying;
  const needOpen = item?.openFirst === true && !opened;
  const unreadable = error !== undefined && item?.openFirst === true;
  const unanswerable = !kind ? 'noAnswerScreen' : read ? kind.unanswerable?.(item!, read.detail) ?? null : null;
  const noteOnly = item?.commentable === 'alone' && answer === null && hasComment(draft?.comment);
  const missing = item && kind && read && !noteOnly ? kind.missing(read.detail, answer, item) : null;
  // Nothing is chosen in a to-do: what becomes of one that closed is told in its own words.
  let goneText = t(outcome === 'sent' ? 'actions.gone.sent' : 'actions.gone.elsewhere');
  if (outcome === 'sent' && selection.covering) goneText = t('actions.detail.done');
  if (outcome !== 'sent' && item?.kind === 'todo') {
    if (entry?.closedState === 'withdrawn') goneText = t('actions.gone.withdrawn');
    else if (entry?.closedState) goneText = t('actions.gone.doneElsewhere');
  }

  const [targetOffscreen, setTargetOffscreen] = useState(false);
  const findAnswerTarget = useCallback((): HTMLElement | null => {
    const root = section.current;
    if (!root || !missing) return null;
    const first = (selector: string) => root.querySelector<HTMLElement>(selector);
    if (missing === 'comment') return first('.action-detail-controls textarea:not(:disabled), .action-detail-controls input:not(:disabled), .action-detail-scroll textarea:not(:disabled), .action-detail-scroll input:not(:disabled)');
    if (missing === 'text') return first('.action-detail-scroll textarea:not(:disabled), .action-detail-scroll input:not(:disabled)');
    if (missing === 'confirmChecks') return first('.action-detail-scroll input[type="checkbox"]:not(:checked), .action-detail-scroll [role="checkbox"][aria-checked="false"]');
    if (missing === 'answerAll') {
      const questions = root.querySelectorAll<HTMLElement>('.action-detail-scroll section[aria-labelledby]');
      for (const question of questions) {
        const options = question.querySelectorAll<HTMLElement>('[role="radio"], [role="checkbox"]');
        const field = question.querySelector<HTMLElement>('textarea:not(:disabled), input:not(:disabled)');
        const answered = [...options].some((option) => option.getAttribute('aria-checked') === 'true')
          || (field instanceof HTMLInputElement || field instanceof HTMLTextAreaElement) && field.value.trim() !== '';
        if (!answered) return options.item(0) ?? field;
      }
      return null;
    }
    if (missing === 'evaluation') return first('.action-detail-controls [role="radio"][aria-checked="false"]');
    return first('.action-detail-controls [role="radio"][aria-checked="false"], .action-detail-controls .choice-button[aria-pressed="false"], .action-detail-scroll [role="radio"][aria-checked="false"], .action-detail-scroll [role="checkbox"][aria-checked="false"], .action-detail-scroll input[type="checkbox"]:not(:checked)');
  }, [missing]);
  useEffect(() => {
    const root = section.current;
    const target = findAnswerTarget();
    if (!root || !target) {
      setTargetOffscreen(false);
      return;
    }
    if (typeof IntersectionObserver === 'undefined') {
      setTargetOffscreen(true);
      return;
    }
    const observer = new IntersectionObserver(([entry]) => setTargetOffscreen(!entry.isIntersecting), {
      root,
      rootMargin: `0px 0px -${send.current?.offsetHeight ?? 0}px 0px`,
      threshold: 0,
    });
    observer.observe(target);
    return () => observer.disconnect();
  }, [findAnswerTarget, answer, item?.rev]);
  const goToAnswer = () => {
    const target = findAnswerTarget();
    if (!target) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches;
    target.scrollIntoView?.({ block: 'nearest', behavior: reduced ? 'auto' : 'smooth' });
    target.focus({ preventScroll: true });
  };
  useEffect(() => {
    if (!gone || !selection.covering || (isKeyboardOpen() && outcome !== 'sent')) return;
    const root = section.current;
    root?.scrollTo?.({ top: root.scrollHeight, behavior: window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ? 'auto' : 'smooth' });
  }, [gone, selection.covering, outcome, next]);

  // Over the list there is no row beside it to press next: the way on is at the foot, where the send button was.
  const onward = gone && selection.covering && (
    <footer className="action-detail-foot">
      <div className="action-detail-send">
        <div className="action-detail-buttons">
          <Button size="sm" variant={next === null ? 'default' : 'primary'} data-press={pressValue('onward', key, next)}
            onClick={() => (next === null ? selection.back() : selection.open(next))}
          >
            {t(next === null ? 'actions.detail.back' : 'actions.detail.next')}
          </Button>
        </div>
      </div>
    </footer>
  );

  if (!item || (!read && !gone)) {
    return (
      <section ref={section} className="action-detail" onKeyDown={onKeyDown} aria-label={t('actions.detail.label')}>
        {item ? <DetailHeader item={item} headingRef={heading} conversation={conversation} onBack={onBack} />
          : onBack && <div className="action-detail-head"><Button size="sm" variant="ghost" onClick={onBack}>← {t('actions.detail.back')}</Button></div>}
        <div className="action-detail-scroll">
          {gone ? <Notice tone="info">{goneText}</Notice> : error !== undefined
            ? <Notice tone="danger" role="alert" action={<Button size="sm" onClick={retry}>{t('actions.retry')}</Button>}>{t('actions.detail.failed', { reason: error })}</Notice>
            : <p className="action-meta-line" role="status"><Spinner /> {t('actions.loading')}</p>}
        </div>
        {onward && <div className="action-detail-guard" {...guard.handlers}>{onward}</div>}
      </section>
    );
  }

  const disabled = gone || busy || waiting !== undefined || needOpen || unreadable;
  const canSend = !disabled && current && missing === null && (fixed !== null || (!outdated && draft !== undefined));

  let hint: string | null = null;
  if (needOpen) hint = t('actions.detail.needOpen');
  else if (!current) hint = t('actions.detail.rereading');
  else if (!fixed && outdated && draft && (answer !== null || hasComment(draft.comment))) hint = t('actions.detail.chooseAgain');
  else if (missing) hint = t(`actions.detail.missing.${missing}`);

  const stamp = [entry?.version ?? 0, item.rev] as const;
  const press = (what: string) => pressValue(what, key, ...stamp);
  const parts = read ? kind?.parts?.(read.detail, item) : undefined;
  const submit = async () => {
    if (!canSend || submitting.current) return;
    submitting.current = true;
    setVerifying(true);
    try {
      // What is already written under an ID goes again under it: a reply that was lost makes no second answer.
      if (fixed && (!saved || saved.rev !== item.rev || !sameAnswer(saved.answer, fixed))) store.writeAnswer(item, fixed);
      await sendDetail(store, answers.send, key, kind!);
    } finally {
      submitting.current = false;
      setVerifying(false);
    }
  };
  const props: DetailProps<unknown, Answer> | null = read && {
    item,
    detail: read.detail,
    draft: answer,
    setDraft: (next, chose = []) => store.writeAnswer(item, next, parts && { parts, used: next ? kind!.used!(next) : [], chose }),
    holds: (part) => (parts ? holdsPart(draft, item.rev, parts, part) : draft?.rev === item.rev),
    press,
    disabled: disabled || unanswerable !== null,
    outdated,
    submit: () => void submit(),
    retry,
  };
  // What came back, in words, where it was one of the choices; anything else stands in the controls themselves.
  const given = returned && item.choices.find((choice) => sameAnswer(choice.answer, splitAnswer(returned.answer!).choice));
  const words = gone ? writtenText(left ?? draft) : '';
  const asker = conversation !== null && conversation !== 'failed' && conversation.archivedAt === null ? conversation : null;
  const archived = conversation !== null && conversation !== 'failed' && conversation.archivedAt !== null;
  let after = 'actions.todo.after';
  if (item.sessionId === null) after = 'actions.todo.noConversation';
  else if (archived) after = 'actions.todo.afterArchived';

  return (
    <section ref={section} className="action-detail" onKeyDown={onKeyDown} aria-label={t('actions.detail.label')} {...pressed}>
      <DetailHeader item={item} headingRef={heading} conversation={conversation} onBack={onBack} />
      <div className="action-detail-guard" {...guard.handlers}>
        <div className="action-detail-scroll">
          <div aria-live="polite" className="action-detail-notices">
            {gone && !selection.covering && <Notice tone="info">{goneText}</Notice>}
            {!gone && entry?.changed && (
              <Notice tone="warning" sub={[...new Set(entry.changed.map((name) => t(`actions.detail.field.${name}`, { defaultValue: name })))].join(' · ') || undefined}>
                {t('actions.detail.changed')}
              </Notice>
            )}
            {!gone && error !== undefined && (
              <Notice tone="danger" action={<Button size="sm" onClick={retry}>{t('actions.retry')}</Button>}>{t('actions.detail.failed', { reason: error })}</Notice>
            )}
          </div>
          {words !== '' && (
            <label className="action-section">
              <span>{t('actions.detail.written')}</span>
              <FormTextarea rows={3} readOnly value={words} />
            </label>
          )}
          {kind && props && <kind.Content {...props} />}
          {!gone && <KeptText draft={draft} />}
          {!kind && <p className="action-meta-line">{t('actions.detail.unknownSource')}</p>}
          {gone && selection.covering && <div aria-live="polite" className="action-detail-notices"><Notice tone="info">{goneText}</Notice></div>}
        </div>
        {onward}
        {!gone && (
          <footer className="action-detail-foot" onFocus={(event) => { focused.current = event.target; }}>
            {/* What is added goes above: the foot stands at the bottom, so nothing below it moves. */}
            <div className="action-detail-controls">
              <div aria-live="polite" className="action-detail-notices">
                {returned && (
                  <Notice tone="warning" action={<Button size="sm" data-press={press('dismiss')} aria-disabled={acting || undefined} onClick={() => void answers.dismiss(key)}>{t('actions.dismiss')}</Button>}>
                    {[returnedText(t, returned), given && t('actions.youChose', { answer: choiceLabel(given) })].filter(Boolean).join(' ')}
                  </Notice>
                )}
                {note && <Notice tone="warning">{noteText(t, note)}</Notice>}
                {unanswerable && <Notice tone="info">{t(`actions.detail.unanswerable.${unanswerable}`)}</Notice>}
              </div>
              {!unanswerable && kind?.Answer && props && <kind.Answer {...props} />}
              {!unanswerable && item.commentable !== null && (
                <RowComment
                  label={t(fixed ? 'actions.todo.note' : 'actions.detail.note')}
                  placeholder={fixed ? t('actions.todo.note') : undefined}
                  value={draft?.comment ?? ''}
                  readOnly={waiting !== undefined || busy}
                  hint={noteOnly ? t('actions.comment.only') : null}
                  onRebind={!fixed && outdated && draft?.choiceId === null ? () => store.rebindComment(item) : undefined}
                  onChange={(text) => store.writeComment(item, text)}
                  onFocus={() => {}}
                  onLeft={() => store.leaveComment(item)}
                  onLeave={() => heading.current!.focus({ preventScroll: true })}
                />
              )}
            </div>
            {!unanswerable && (
              <div ref={send} className="action-detail-send">
                {item.irreversible && <p className="action-detail-irreversible">{t('actions.detail.irreversible')}</p>}
                {fixed && (
                  <div className="action-detail-todo">
                    <p>{t(after)}</p>
                    {asker && (
                      <Button size="sm" variant="ghost" data-press={press('ask')} onClick={() => openChat(asker.projectId, asker.id, asker.title)}>
                        {t('actions.todo.ask')}
                      </Button>
                    )}
                  </div>
                )}
                {waiting ? (
                  <HeldStatus rowKey={key} held={waiting} previous={draft !== undefined && draft.holdId !== waiting.id} busy={acting}
                    onCancel={() => { if (!acting) answers.cancelInPlace(key); }}
                  />
                ) : sending !== undefined ? (
                  <div className="action-row-state">
                    <span>{t('actions.queued')}</span>
                    <Button size="sm" data-press={press('cancel')} aria-disabled={acting || undefined} onClick={() => { if (!acting) answers.cancelInPlace(key); }}>{t('actions.cancel')}</Button>
                  </div>
                ) : (
                  <div className="action-detail-buttons">
                    {hint && targetOffscreen ? (
                      <button type="button" className="action-detail-hint action-detail-hint-button" aria-label={t('actions.detail.goToAnswer', { answer: hint })} onClick={goToAnswer}>{hint}</button>
                    ) : <span className="action-detail-hint" role="status">{hint}</span>}
                    {needOpen && <Button size="sm" data-press={press('open')} onClick={() => selection.open(key)}>{t('actions.open')}</Button>}
                    <Button size="sm" variant="primary" data-press={press('send')} aria-disabled={!canSend || undefined} onClick={() => void submit()}>{t(fixed ? 'actions.todo.done' : 'actions.detail.send')}</Button>
                  </div>
                )}
              </div>
            )}
          </footer>
        )}
      </div>
    </section>
  );
}
