import { fireEvent, render, screen } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PendingQuestionTerminalCard } from './PendingQuestionTerminalCard';
import { InteractionPendingBanner } from './InteractionPendingBanner';

vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));

const questions = [
  { question: 'a?', header: 'A', multiSelect: false, options: [{ label: 'x' }, { label: 'y' }] },
  { question: 'b?', header: 'B', multiSelect: true, options: [{ label: 'z' }] },
];

describe('PendingQuestionTerminalCard', () => {
  it('shows every question, why it is answered in the terminal, and a button that opens it', () => {
    const onOpenTerminal = vi.fn();
    render(<PendingQuestionTerminalCard questions={questions} reason="multiple_questions" onOpenTerminal={onOpenTerminal} />);
    expect(screen.getByRole('region', { name: 'a?' })).toBeInTheDocument();
    expect(screen.getByRole('region', { name: 'b?' })).toBeInTheDocument();
    expect(screen.getByText('conversation.pendingQuestion.terminalOnly.multiple_questions')).toBeInTheDocument();
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    fireEvent.click(screen.getByRole('button', { name: /openTerminal/ }));
    expect(onOpenTerminal).toHaveBeenCalledTimes(1);
  });

  it('uses the general wording when the reason is unknown, and no button when the view cannot switch', () => {
    render(<PendingQuestionTerminalCard questions={questions} />);
    expect(screen.getByText('conversation.pendingQuestion.terminalOnly.generic')).toBeInTheDocument();
    expect(screen.queryByRole('button')).not.toBeInTheDocument();
  });
});

describe('InteractionPendingBanner', () => {
  it('is the plain waiting banner for a signal with no content and no known reason (an older hook)', () => {
    render(<InteractionPendingBanner onChangeViewMode={vi.fn()} />);
    expect(screen.getByRole('status')).toHaveTextContent('conversation.pendingInteraction.message');
    expect(screen.getByRole('status')).not.toHaveTextContent('issue');
  });

  it.each(['too_large', 'invalid_shape', 'no_node'] as const)('says why the question content is missing: %s', (issue) => {
    render(<InteractionPendingBanner onChangeViewMode={vi.fn()} issue={issue} />);
    expect(screen.getByRole('status')).toHaveTextContent(`conversation.pendingInteraction.issue.${issue}`);
  });

  it('opens the terminal view', () => {
    const onChangeViewMode = vi.fn();
    render(<InteractionPendingBanner onChangeViewMode={onChangeViewMode} />);
    fireEvent.click(screen.getByRole('button', { name: /openTerminal/ }));
    expect(onChangeViewMode).toHaveBeenCalledWith('terminal');
  });
});
