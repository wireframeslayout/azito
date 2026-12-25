import { useState } from 'react';
import { act, fireEvent, render, renderHook, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { InteractionAnswerCard } from './InteractionAnswerCard';
import { ANSWER_CONFIRM_TIMEOUT_MS, useAnswerSubmission } from './useAnswerSubmission';
import { selectCard } from './pendingQuestion';
import { apiWithStatus } from '../../api/client';
import type { PendingQuestion, PendingQuestionScreen } from './transcriptTypes';

vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../api/client', () => ({ apiWithStatus: vi.fn() }));

const TOOL_USE_ID = 'toolu_01ABC';
const FINGERPRINT = 'a'.repeat(64);
const NEW_FINGERPRINT = 'b'.repeat(64);

/** The picker as the server read it from the terminal: numbers are the ones the terminal draws. */
const seasonScreen: PendingQuestionScreen = {
  header: '季節',
  question: '好きな季節は?',
  options: [{ number: 1, label: '春', description: null }, { number: 2, label: '夏', description: null }, { number: 3, label: '秋', description: null }],
  fingerprint: FINGERPRINT,
};
/** What the terminal shows after it changed: other options. */
const colorScreen: PendingQuestionScreen = {
  header: '色',
  question: '好きな色は?',
  options: [{ number: 1, label: '赤', description: null }, { number: 2, label: '青', description: '落ち着いた色' }],
  fingerprint: NEW_FINGERPRINT,
};
const pendingOf = (screenRead: PendingQuestionScreen, toolUseId: string | null = TOOL_USE_ID): PendingQuestion => ({
  questions: [],
  screen: screenRead,
  answerable: true,
  openedAt: 1_000,
  ...(toolUseId === null ? {} : { toolUseId }),
});

interface HarnessProps {
  /** サーバーがまだこの質問を開いているとみなすか（ポーリングの結果）。 */
  live?: boolean;
  /** 会話の記録のエントリ件数。増えると端末が進んだとみなされ、据え置きが終わる。 */
  entryCount?: number;
  onOpenTerminal?: () => void;
  /** 質問の識別子を持つか（古いフックの質問は持たない）。 */
  withId?: boolean;
  /** 「再読み取り」ボタンで、ポーリングが返す質問に差し替える（端末の表示が、送ったあとに変わる場合）。 */
  polled?: PendingQuestion;
  /** はじめに開いている質問（省略時は 1 問・単一選択）。 */
  initial?: PendingQuestion;
}

/** ConversationView と同じ組み合わせ: 送信の経過はカードの外のフックが持ち、質問が閉じても据え置く。端末の表示が変わったら、サーバーが返した質問に差し替える。 */
function Harness({ live = true, entryCount = 0, onOpenTerminal, withId = true, polled, initial }: HarnessProps) {
  const [pending, setPending] = useState<PendingQuestion>(initial ?? pendingOf(seasonScreen, withId ? TOOL_USE_ID : null));
  const { submission, submit } = useAnswerSubmission(7, '%3', setPending);
  const { card } = selectCard(live ? pending : null, live, submission, entryCount);
  if (card === null) return null;
  return (
    <>
      {polled !== undefined && <button type="button" onClick={() => setPending(polled)}>poll</button>}
      <InteractionAnswerCard
      key={`${card.questionKey}:${card.fingerprint}`}
      questions={card.questions}
      fingerprint={card.fingerprint}
      submission={submission !== null && submission.questionKey === card.questionKey ? submission : null}
      onSubmit={(choices) => submit({ questions: card.questions, questionKey: card.questionKey, toolUseId: card.toolUseId, fingerprint: card.fingerprint, choices, entryCount })}
      onOpenTerminal={onOpenTerminal}
      />
    </>
  );
}

const sendButton = () => screen.getByRole('button', { name: /conversation\.pendingQuestion\.(sendButton|sending|sendButtonSent)/ });
const radio = (name: RegExp) => screen.getByRole('radio', { name });

beforeEach(() => { vi.mocked(apiWithStatus).mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe('InteractionAnswerCard: choosing does not send', () => {
  it('only selects on click, and the choice can be changed before sending', () => {
    render(<Harness />);
    fireEvent.click(radio(/夏/));
    expect(radio(/夏/)).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(radio(/秋/));
    expect(radio(/秋/)).toHaveAttribute('aria-checked', 'true');
    expect(radio(/夏/)).toHaveAttribute('aria-checked', 'false');
    expect(apiWithStatus).not.toHaveBeenCalled();
  });

  it('only selects on Enter and Space too', () => {
    render(<Harness />);
    fireEvent.keyDown(radio(/春/), { key: 'Enter' });
    expect(radio(/春/)).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(radio(/春/), { key: 'ArrowDown' });
    expect(radio(/夏/)).toHaveAttribute('aria-checked', 'true');
    expect(apiWithStatus).not.toHaveBeenCalled();
  });

  it('keeps Send disabled while nothing is chosen, and says why', () => {
    render(<Harness />);
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    expect(sendButton()).toHaveAccessibleDescription('conversation.pendingQuestion.chooseToSend');
    fireEvent.click(radio(/春/));
    expect(sendButton()).toBeEnabled();
    expect(sendButton()).toHaveAccessibleDescription('conversation.pendingQuestion.pressToSend');
  });
});

describe('InteractionAnswerCard: sending', () => {
  it('sends the digit key of the chosen option with the question ID when Send is pressed, then shows the sent state', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    render(<Harness />);
    fireEvent.click(radio(/夏/));
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument());
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
    expect(apiWithStatus).toHaveBeenCalledWith('/transcripts/window-signal', {
      method: 'POST',
      body: JSON.stringify({ windowId: 7, paneId: '%3', action: 'answer', key: '2', fingerprint: FINGERPRINT, toolUseId: TOOL_USE_ID }),
    });
    expect(radio(/夏/)).toHaveAttribute('aria-checked', 'true');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
  });

  it('sends a question that has no ID (an older hook) without one: the fingerprint names what is answered', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    render(<Harness withId={false} />);
    fireEvent.click(radio(/秋/));
    fireEvent.click(sendButton());
    await screen.findByText('conversation.pendingQuestion.sent');
    expect(JSON.parse((vi.mocked(apiWithStatus).mock.calls[0][1] as { body: string }).body)).toEqual({ windowId: 7, paneId: '%3', action: 'answer', key: '3', fingerprint: FINGERPRINT });
  });

  it('shows the options of the terminal\'s picker, in its order, with what it says under each', () => {
    render(<Harness />);
    expect(screen.getByText('好きな季節は?')).toBeInTheDocument();
    expect(screen.getAllByRole('radio').map((element) => element.textContent?.replace('○', ''))).toEqual(['春', '夏', '秋']);
  });

  it('shows the busy state while the request is in flight, and cannot be sent twice or changed', async () => {
    let resolve: (value: { status: number; body: { ok: true } }) => void = () => {};
    vi.mocked(apiWithStatus).mockReturnValue(new Promise((r) => { resolve = r; }));
    render(<Harness />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    expect(sendButton()).toHaveTextContent('conversation.pendingQuestion.sending');
    fireEvent.click(sendButton());
    fireEvent.click(radio(/夏/));
    expect(radio(/春/)).toHaveAttribute('aria-checked', 'true');
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
    await act(async () => { resolve({ status: 200, body: { ok: true } }); });
    expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument();
  });

  it('does not send on Enter in an option row, only the Send button sends', () => {
    render(<Harness />);
    fireEvent.keyDown(radio(/秋/), { key: 'Enter' });
    fireEvent.keyDown(radio(/秋/), { key: ' ' });
    expect(apiWithStatus).not.toHaveBeenCalled();
  });
});

describe('InteractionAnswerCard: failures', () => {
  it.each([
    [409, { error: 'question_not_current' }, 'failedStale'],
    [409, { error: 'question_screen_gone' }, 'failedScreenGone'],
    [500, { error: 'boom' }, 'failedRequest'],
  ])('reports status %i %j with its own reason, a terminal button, and no retry', async (status, body, key) => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status, body });
    const onOpenTerminal = vi.fn();
    render(<Harness onOpenTerminal={onOpenTerminal} />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent(`conversation.pendingQuestion.${key}`);
    fireEvent.click(screen.getByRole('button', { name: /openTerminal/ }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    fireEvent.click(radio(/夏/));
    expect(radio(/夏/)).toHaveAttribute('aria-checked', 'false');
    expect(screen.queryByRole('button', { name: /sendButton/ })).not.toBeInTheDocument();
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
  });

  it('keeps the focus on Send after it is pressed (it is only aria-disabled), and does not send twice', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    render(<Harness />);
    fireEvent.click(radio(/春/));
    sendButton().focus();
    fireEvent.click(sendButton());
    expect(sendButton()).toHaveFocus();
    fireEvent.click(sendButton());
    await screen.findByText('conversation.pendingQuestion.sent');
    expect(sendButton()).toHaveFocus();
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
  });

  it('lets the answer be chosen again and sent again after a 503 (nothing was sent), with its own reason', async () => {
    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 503, body: { error: 'question_screen_unreadable' } });
    const onOpenTerminal = vi.fn();
    render(<Harness onOpenTerminal={onOpenTerminal} />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('conversation.pendingQuestion.failedScreenUnreadable');
    expect(screen.getByRole('button', { name: /openTerminal/ })).toBeInTheDocument();
    expect(radio(/春/)).toHaveAttribute('aria-checked', 'true');
    expect(sendButton()).not.toHaveAttribute('aria-disabled');
    expect(sendButton()).toHaveTextContent('conversation.pendingQuestion.sendButton');
    expect(sendButton()).not.toHaveTextContent('sendButtonSent');

    fireEvent.click(radio(/秋/));
    expect(radio(/秋/)).toHaveAttribute('aria-checked', 'true');
    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 200, body: { ok: true } });
    fireEvent.click(sendButton());
    await screen.findByText('conversation.pendingQuestion.sent');
    expect(apiWithStatus).toHaveBeenCalledTimes(2);
    expect(JSON.parse((vi.mocked(apiWithStatus).mock.calls[1][1] as { body: string }).body).key).toBe('3');
  });

  it('replaces the card with what the server read again when the terminal changed (409 question_screen_changed: nothing was sent), clears the choice, says so, and sends the new fingerprint with the next choice', async () => {
    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 409, body: { error: 'question_screen_changed', pendingQuestion: pendingOf(colorScreen) } as never });
    render(<Harness onOpenTerminal={vi.fn()} />);
    fireEvent.click(radio(/夏/));
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('conversation.pendingQuestion.failedScreenChanged');
    expect(screen.getByText('好きな色は?')).toBeInTheDocument();
    expect(screen.getAllByRole('radio').map((element) => element.textContent?.replace('○', ''))).toEqual(['赤', '青落ち着いた色']);
    expect(screen.getAllByRole('radio').every((element) => element.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    expect(sendButton()).toHaveAccessibleDescription('conversation.pendingQuestion.chooseToSend');
    expect(screen.getByRole('button', { name: /openTerminal/ })).toBeInTheDocument();

    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 200, body: { ok: true } });
    fireEvent.click(radio(/青/));
    fireEvent.click(sendButton());
    await screen.findByText('conversation.pendingQuestion.sent');
    expect(JSON.parse((vi.mocked(apiWithStatus).mock.calls[1][1] as { body: string }).body)).toEqual({ windowId: 7, paneId: '%3', action: 'answer', key: '2', fingerprint: NEW_FINGERPRINT, toolUseId: TOOL_USE_ID });
  });

  it('does not keep the previous choice when the terminal changed after a 503 and the poll brings the card again with another order (it must be chosen again, and cannot be sent before)', async () => {
    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 503, body: { error: 'question_screen_unreadable' } });
    const reordered: PendingQuestionScreen = { ...seasonScreen, options: [seasonScreen.options[2], seasonScreen.options[1], seasonScreen.options[0]], fingerprint: NEW_FINGERPRINT };
    render(<Harness polled={pendingOf(reordered)} />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    await screen.findByRole('alert');
    expect(radio(/春/)).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(screen.getByRole('button', { name: 'poll' }));
    expect(screen.getAllByRole('radio').map((element) => element.textContent?.replace('○', ''))).toEqual(['秋', '夏', '春']);
    expect(screen.getAllByRole('radio').every((element) => element.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    fireEvent.click(sendButton());
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
  });

  it('shows no old choice on a card rebuilt for another fingerprint after a failure that cannot be sent again', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 500, body: { error: 'boom' } });
    render(<Harness polled={pendingOf(colorScreen)} />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    await screen.findByRole('alert');
    fireEvent.click(screen.getByRole('button', { name: 'poll' }));
    expect(screen.getByText('好きな色は?')).toBeInTheDocument();
    expect(screen.getAllByRole('radio').every((element) => element.getAttribute('aria-checked') === 'false')).toBe(true);
  });

  it('does not keep the previous choice across a changed terminal, even if the new picker has an option at the same place', async () => {
    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 409, body: { error: 'question_screen_changed', pendingQuestion: pendingOf(colorScreen) } as never });
    render(<Harness />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    await screen.findByRole('alert');
    expect(radio(/赤/)).toHaveAttribute('aria-checked', 'false');
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
  });

  it.each([
    [409, { error: 'question_screen_gone' }],
    [500, { error: 'boom' }],
  ])('does not allow a second send after status %i (it may have been sent)', async (status, body) => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status, body });
    render(<Harness />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    await screen.findByRole('alert');
    expect(screen.queryByRole('button', { name: /sendButton/ })).not.toBeInTheDocument();
  });

  it.each([
    [409, { error: 'question_screen_gone' }],
    [500, { error: 'boom' }],
  ])('moves the focus to the result when Send, which had it, goes away after status %i', async (status, body) => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status, body });
    render(<Harness />);
    fireEvent.click(radio(/春/));
    sendButton().focus();
    fireEvent.click(sendButton());
    const alert = await screen.findByRole('alert');
    // The focus is moved by an effect after the result is drawn.
    await waitFor(() => expect(alert).toHaveFocus());
  });

  it('does not take the focus from another control when the result appears', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 500, body: { error: 'x' } });
    render(<><input aria-label="elsewhere" /><Harness /></>);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    screen.getByLabelText('elsewhere').focus();
    const alert = await screen.findByRole('alert');
    expect(alert).not.toHaveFocus();
    expect(screen.getByLabelText('elsewhere')).toHaveFocus();
  });

  it('reports a failed request distinctly from a closed question', async () => {
    vi.mocked(apiWithStatus).mockRejectedValue(new Error('network'));
    render(<Harness />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    expect(await screen.findByRole('alert')).toHaveTextContent('conversation.pendingQuestion.failedRequest');
  });

  it('leaves out the terminal button when the view cannot switch', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 500, body: { error: 'x' } });
    render(<Harness />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    await screen.findByRole('alert');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('InteractionAnswerCard: the confirmation survives the question closing', () => {
  it('after the wait without the screen moving on, asks to check the terminal', async () => {
    vi.useFakeTimers();
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    const onOpenTerminal = vi.fn();
    render(<Harness onOpenTerminal={onOpenTerminal} />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_CONFIRM_TIMEOUT_MS - 1); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('alert')).toHaveTextContent('conversation.pendingQuestion.unconfirmed');
    fireEvent.click(screen.getByRole('button', { name: /openTerminal/ }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  it('the poll reports the question closed before the response arrives: the card stays, in its sending state, and cannot be answered again', async () => {
    vi.useFakeTimers();
    let resolve: (value: { status: number; body: { ok: true } }) => void = () => {};
    vi.mocked(apiWithStatus).mockReturnValue(new Promise((r) => { resolve = r; }));
    const { rerender } = render(<Harness />);
    fireEvent.click(radio(/夏/));
    fireEvent.click(sendButton());

    rerender(<Harness live={false} />);
    expect(radio(/夏/)).toHaveAttribute('aria-checked', 'true');
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');

    await act(async () => { resolve({ status: 200, body: { ok: true } }); });
    expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument();
    expect(radio(/夏/)).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(radio(/春/));
    expect(radio(/春/)).toHaveAttribute('aria-checked', 'false');
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
  });

  it('keeps the 20 second wait after the question closed, then asks to check the terminal', async () => {
    vi.useFakeTimers();
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    const { rerender } = render(<Harness />);
    fireEvent.click(radio(/秋/));
    fireEvent.click(sendButton());
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    rerender(<Harness live={false} />);

    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_CONFIRM_TIMEOUT_MS - 1); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('alert')).toHaveTextContent('conversation.pendingQuestion.unconfirmed');
    expect(radio(/秋/)).toHaveAttribute('aria-checked', 'true');
  });

  it('shows a failure whose response came after the question closed', async () => {
    let resolve: (value: { status: number; body: { error: string } }) => void = () => {};
    vi.mocked(apiWithStatus).mockReturnValue(new Promise((r) => { resolve = r; }));
    const { rerender } = render(<Harness />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    rerender(<Harness live={false} />);
    await act(async () => { resolve({ status: 409, body: { error: 'question_screen_gone' } }); });
    expect(screen.getByRole('alert')).toHaveTextContent('conversation.pendingQuestion.failedScreenGone');
  });

  it('goes away once the conversation log moves on (a new entry arrived)', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    const { rerender } = render(<Harness entryCount={5} />);
    fireEvent.click(radio(/春/));
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument());
    rerender(<Harness live={false} entryCount={5} />);
    expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument();
    rerender(<Harness live={false} entryCount={6} />);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
  });
});

describe('useAnswerSubmission: an answer that comes back after the conversation was switched', () => {
  const request = { questions: [{ question: 'q', multiSelect: false, options: [{ label: 'a' }] }], questionKey: TOOL_USE_ID, toolUseId: TOOL_USE_ID, fingerprint: FINGERPRINT, choices: [[0]], entryCount: 0 };
  const changedBody = { error: 'question_screen_changed', pendingQuestion: pendingOf(colorScreen) } as never;

  it('replaces the card with the question the server read when the conversation is still the one the answer was sent from', async () => {
    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 409, body: changedBody });
    const onQuestionChanged = vi.fn();
    const { result } = renderHook(() => useAnswerSubmission(7, '%3', onQuestionChanged));
    act(() => result.current.submit(request));
    await waitFor(() => expect(onQuestionChanged).toHaveBeenCalledWith(pendingOf(colorScreen)));
  });

  it.each([
    ['another window', (rerender: (props: { windowId: number; paneId: string }) => void) => rerender({ windowId: 8, paneId: '%3' })],
    ['another pane', (rerender: (props: { windowId: number; paneId: string }) => void) => rerender({ windowId: 7, paneId: '%4' })],
  ])('does not hand the old question to the new conversation (%s)', async (_name, switchConversation) => {
    let respond: (value: { status: number; body: never }) => void = () => {};
    vi.mocked(apiWithStatus).mockReturnValueOnce(new Promise((resolve) => { respond = resolve as typeof respond; }));
    const onQuestionChanged = vi.fn();
    const { result, rerender } = renderHook(({ windowId, paneId }) => useAnswerSubmission(windowId, paneId, onQuestionChanged), { initialProps: { windowId: 7, paneId: '%3' } });
    act(() => result.current.submit(request));
    switchConversation(rerender);
    await act(async () => { respond({ status: 409, body: changedBody }); });
    expect(onQuestionChanged).not.toHaveBeenCalled();
  });

  it('does not hand it over after reset() either (the same window and pane, another conversation)', async () => {
    let respond: (value: { status: number; body: never }) => void = () => {};
    vi.mocked(apiWithStatus).mockReturnValueOnce(new Promise((resolve) => { respond = resolve as typeof respond; }));
    const onQuestionChanged = vi.fn();
    const { result } = renderHook(() => useAnswerSubmission(7, '%3', onQuestionChanged));
    act(() => result.current.submit(request));
    act(() => result.current.reset());
    await act(async () => { respond({ status: 409, body: changedBody }); });
    expect(onQuestionChanged).not.toHaveBeenCalled();
  });
});

describe('InteractionAnswerCard: several questions at once', () => {
  const set: PendingQuestion = {
    ...pendingOf(seasonScreen), answersAsSet: true,
    questions: [
      { question: '好きな季節は?', header: '季節', multiSelect: false, options: [{ label: '春' }, { label: '夏' }] },
      { question: '好きな飲み物は?', header: '飲み物', multiSelect: true, options: [{ label: '水' }, { label: 'お茶' }, { label: 'コーヒー' }] },
    ],
  };
  const box = (name: RegExp) => screen.getByRole('checkbox', { name });
  const choose = () => { fireEvent.click(radio(/夏/)); fireEvent.click(box(/コーヒー/)); fireEvent.click(box(/水/)); };

  it('can be sent once every question has a choice, and sends the numbers of all of them', async () => {
    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 200, body: { ok: true } as never });
    render(<Harness initial={set} />);
    fireEvent.click(radio(/夏/));
    expect(sendButton()).toHaveAttribute('aria-disabled', 'true');
    expect(screen.getByText('conversation.pendingQuestion.chooseAllToSend')).toBeInTheDocument();
    fireEvent.click(box(/コーヒー/)); fireEvent.click(box(/お茶/)); fireEvent.click(box(/水/)); fireEvent.click(box(/お茶/));
    fireEvent.click(sendButton());
    expect(JSON.parse(vi.mocked(apiWithStatus).mock.calls[0][1]!.body as string)).toEqual({ windowId: 7, paneId: '%3', action: 'answer_set', answers: [[2], [1, 3]], toolUseId: TOOL_USE_ID });
    await waitFor(() => expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument());
    expect(box(/水/)).toHaveAttribute('aria-disabled', 'true');
  });

  it('keeps the choices, and can be sent again, when it was stopped partway', async () => {
    vi.mocked(apiWithStatus).mockResolvedValueOnce({ status: 409, body: { error: 'question_answer_incomplete', pendingQuestion: set } as never }).mockResolvedValueOnce({ status: 200, body: { ok: true } as never });
    render(<Harness initial={set} />);
    choose();
    fireEvent.click(sendButton());
    await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent('conversation.pendingQuestion.failedIncomplete'));
    expect([radio(/夏/), box(/水/), box(/コーヒー/)].map((row) => row.getAttribute('aria-checked'))).toEqual(['true', 'true', 'true']);
    fireEvent.click(box(/水/));
    fireEvent.click(sendButton());
    expect(JSON.parse(vi.mocked(apiWithStatus).mock.calls[1][1]!.body as string).answers).toEqual([[2], [3]]);
  });
});
