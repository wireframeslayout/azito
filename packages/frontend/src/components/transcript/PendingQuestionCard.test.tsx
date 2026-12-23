import { fireEvent, render, screen, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import { PendingQuestionCard } from './PendingQuestionCard';
import type { PendingQuestionItem } from './transcriptTypes';

vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));

const single: PendingQuestionItem = {
  question: '好きな季節は?', header: '季節', multiSelect: false,
  options: [{ label: '春', description: '桜' }, { label: '夏' }, { label: '秋' }],
};
const multi: PendingQuestionItem = {
  question: '付けるものは?', header: '具', multiSelect: true,
  options: [{ label: '煮卵' }, { label: 'チャーシュー', description: '厚切り' }],
};

describe('PendingQuestionCard', () => {
  it('lists every question as its own group with its header, text and options', () => {
    render(<PendingQuestionCard questions={[single, multi]} />);
    const first = screen.getByRole('region', { name: '好きな季節は?' });
    const second = screen.getByRole('region', { name: '付けるものは?' });
    expect(within(first).getByText('季節')).toBeInTheDocument();
    expect(within(first).getByText('桜')).toBeInTheDocument();
    expect(within(second).getByText('具')).toBeInTheDocument();
    expect(within(second).getByText('厚切り')).toBeInTheDocument();
    expect(screen.getAllByText('conversation.pendingQuestion.questionOf')).toHaveLength(2);
  });

  it('says whether a question takes one choice or several', () => {
    render(<PendingQuestionCard questions={[single, multi]} />);
    expect(screen.getByText('conversation.pendingQuestion.selectOne')).toBeInTheDocument();
    expect(screen.getByText('conversation.pendingQuestion.selectMany')).toBeInTheDocument();
  });

  it('is display-only without a choice: lists, not controls', () => {
    render(<PendingQuestionCard questions={[single, multi]} />);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.queryByRole('checkbox')).not.toBeInTheDocument();
    expect(screen.getAllByRole('list')).toHaveLength(2);
    expect(screen.getAllByRole('listitem')).toHaveLength(5);
  });

  it('announces the question to assistive technology', () => {
    render(<PendingQuestionCard questions={[single]} />);
    expect(screen.getByRole('status')).toHaveTextContent('conversation.pendingQuestion.announce');
  });

  it('makes the first question a radio group named by its text, selected by click and by keyboard', () => {
    const onSelect = vi.fn();
    render(<PendingQuestionCard questions={[single]} choice={{ selected: [[], []], disabled: false, onSelect }} />);
    const group = screen.getByRole('radiogroup', { name: '好きな季節は?' });
    const radios = within(group).getAllByRole('radio');
    expect(radios).toHaveLength(3);
    expect(radios.every((radio) => radio.getAttribute('aria-checked') === 'false')).toBe(true);
    fireEvent.click(radios[1]);
    expect(onSelect).toHaveBeenLastCalledWith(0, 1);
    radios[2].focus();
    fireEvent.keyDown(radios[2], { key: 'Enter' });
    expect(onSelect).toHaveBeenLastCalledWith(0, 2);
    fireEvent.keyDown(radios[0], { key: ' ' });
    expect(onSelect).toHaveBeenLastCalledWith(0, 0);
  });

  it('marks the chosen option and stops accepting input while disabled', () => {
    const onSelect = vi.fn();
    render(<PendingQuestionCard questions={[single]} choice={{ selected: [[1]], disabled: true, onSelect }} />);
    const radios = screen.getAllByRole('radio');
    expect(radios[1]).toHaveAttribute('aria-checked', 'true');
    expect(radios.every((radio) => radio.getAttribute('aria-disabled') === 'true')).toBe(true);
    expect(radios.every((radio) => !radio.hasAttribute('tabindex'))).toBe(true);
    fireEvent.click(radios[0]);
    fireEvent.keyDown(radios[0], { key: 'Enter' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('makes every question operable when several are shown, each with its own choices', () => {
    const onSelect = vi.fn();
    render(<PendingQuestionCard questions={[single, multi]} choice={{ selected: [[], [0]], disabled: false, onSelect }} />);
    expect(screen.getAllByRole('radio')).toHaveLength(3);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes[0]).toHaveAttribute('aria-checked', 'true');
    fireEvent.click(boxes[1]);
    expect(onSelect).toHaveBeenLastCalledWith(1, 1);
  });

  it('renders the footer', () => {
    render(<PendingQuestionCard questions={[single]} footer={<p>footer-text</p>} />);
    expect(screen.getByText('footer-text')).toBeInTheDocument();
  });
});
