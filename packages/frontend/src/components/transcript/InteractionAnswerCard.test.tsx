import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ANSWER_CONFIRM_TIMEOUT_MS, InteractionAnswerCard } from './InteractionAnswerCard';
import { apiWithStatus } from '../../api/client';
import type { PendingQuestionItem } from './transcriptTypes';

vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));
vi.mock('../../api/client', () => ({ apiWithStatus: vi.fn() }));

const question: PendingQuestionItem = { question: '好きな季節は?', multiSelect: false, options: [{ label: '春' }, { label: '夏' }, { label: '秋' }] };

function renderCard(props: Partial<React.ComponentProps<typeof InteractionAnswerCard>> = {}) {
  const onSettled = vi.fn();
  const onOpenTerminal = vi.fn();
  render(<InteractionAnswerCard windowId={7} paneId="%3" question={question} openedAt={1234} onSettled={onSettled} onOpenTerminal={onOpenTerminal} {...props} />);
  return { onSettled, onOpenTerminal };
}

beforeEach(() => { vi.mocked(apiWithStatus).mockReset(); });
afterEach(() => { vi.useRealTimers(); });

describe('InteractionAnswerCard', () => {
  it('sends the digit key of the chosen option with the question generation, then shows the sent state', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    const { onSettled } = renderCard();
    fireEvent.click(screen.getByRole('radio', { name: /夏/ }));
    await waitFor(() => expect(onSettled).toHaveBeenCalledTimes(1));
    expect(apiWithStatus).toHaveBeenCalledWith('/transcripts/window-signal', {
      method: 'POST',
      body: JSON.stringify({ windowId: 7, paneId: '%3', action: 'answer', key: '2', openedAt: 1234 }),
    });
    expect(screen.getByRole('radio', { name: /夏/ })).toHaveAttribute('aria-checked', 'true');
    expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument();
  });

  it('can be answered from the keyboard alone', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    renderCard();
    const third = screen.getByRole('radio', { name: /秋/ });
    third.focus();
    fireEvent.keyDown(third, { key: 'Enter' });
    await waitFor(() => expect(apiWithStatus).toHaveBeenCalledTimes(1));
    expect(JSON.parse((vi.mocked(apiWithStatus).mock.calls[0][1] as RequestInit).body as string).key).toBe('3');
  });

  it('sends one answer even when tapped twice', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    renderCard();
    const first = screen.getByRole('radio', { name: /春/ });
    fireEvent.click(first);
    fireEvent.click(screen.getByRole('radio', { name: /夏/ }));
    await waitFor(() => expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument());
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
  });

  it('reports a closed question (409) with its reason, a terminal button, and no retry', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 409, body: { error: 'No pending question for this request' } });
    const { onSettled, onOpenTerminal } = renderCard();
    fireEvent.click(screen.getByRole('radio', { name: /春/ }));
    const alert = await screen.findByRole('alert');
    expect(alert).toHaveTextContent('conversation.pendingQuestion.failedStale');
    expect(onSettled).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('button', { name: /openTerminal/ }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
    fireEvent.click(screen.getByRole('radio', { name: /夏/ }));
    expect(apiWithStatus).toHaveBeenCalledTimes(1);
  });

  it('reports a failed request distinctly from a closed question', async () => {
    vi.mocked(apiWithStatus).mockRejectedValue(new Error('network'));
    renderCard();
    fireEvent.click(screen.getByRole('radio', { name: /春/ }));
    expect(await screen.findByRole('alert')).toHaveTextContent('conversation.pendingQuestion.failedRequest');
  });

  it('does not stay a success when the screen never moves on: after the wait it asks to check the terminal', async () => {
    vi.useFakeTimers();
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 200, body: { ok: true } });
    const { onOpenTerminal } = renderCard();
    fireEvent.click(screen.getByRole('radio', { name: /春/ }));
    await act(async () => { await vi.advanceTimersByTimeAsync(0); });
    expect(screen.getByText('conversation.pendingQuestion.sent')).toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(ANSWER_CONFIRM_TIMEOUT_MS - 1); });
    expect(screen.queryByRole('alert')).not.toBeInTheDocument();
    await act(async () => { await vi.advanceTimersByTimeAsync(1); });
    expect(screen.getByRole('alert')).toHaveTextContent('conversation.pendingQuestion.unconfirmed');
    fireEvent.click(screen.getByRole('button', { name: /openTerminal/ }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  it('leaves out the terminal button when the view cannot switch', async () => {
    vi.mocked(apiWithStatus).mockResolvedValue({ status: 500, body: { error: 'x' } });
    renderCard({ onOpenTerminal: undefined });
    fireEvent.click(screen.getByRole('radio', { name: /春/ }));
    await screen.findByRole('alert');
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});
