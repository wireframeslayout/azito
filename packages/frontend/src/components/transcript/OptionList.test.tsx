import { fireEvent, render, screen } from '@testing-library/react';
import { useState } from 'react';
import { describe, expect, it, vi } from 'vitest';
import { OptionList, type OptionListKind } from './OptionList';

const options = [{ value: 'a', label: '春' }, { value: 'b', label: '夏' }, { value: 'c', label: '秋' }, { value: 'd', label: '冬' }];

/** 選択を持つ呼び出し側（回答カードと同じ）。 */
function Controlled({ kind = 'radio', initial = null, disabled = false, focusable = true }: { kind?: OptionListKind; initial?: string | null; disabled?: boolean; focusable?: boolean }) {
  const [selected, setSelected] = useState<string | null>(initial);
  return (
    <>
      <span id="label">季節</span>
      <OptionList options={options} kind={kind} ariaLabelledBy="label" disabled={disabled} focusable={focusable} selectedValues={new Set(selected === null ? [] : [selected])} onSelect={setSelected} />
    </>
  );
}

const radios = () => screen.getAllByRole('radio');

describe('OptionList as a radio group', () => {
  it('is a radiogroup named by its label', () => {
    render(<Controlled />);
    expect(screen.getByRole('radiogroup', { name: '季節' })).toBeInTheDocument();
  });

  it('has one Tab stop: the first option while nothing is chosen', () => {
    render(<Controlled />);
    expect(radios().map((r) => r.getAttribute('tabindex'))).toEqual(['0', '-1', '-1', '-1']);
  });

  it('has one Tab stop: the chosen option', () => {
    render(<Controlled initial="c" />);
    expect(radios().map((r) => r.getAttribute('tabindex'))).toEqual(['-1', '-1', '0', '-1']);
  });

  it.each([['ArrowDown'], ['ArrowRight']])('%s moves to the next option, selects it and focuses it', (key) => {
    render(<Controlled />);
    radios()[0].focus();
    fireEvent.keyDown(radios()[0], { key });
    expect(radios()[1]).toHaveAttribute('aria-checked', 'true');
    expect(radios()[1]).toHaveFocus();
    expect(radios()[1]).toHaveAttribute('tabindex', '0');
    expect(radios()[0]).toHaveAttribute('tabindex', '-1');
  });

  it.each([['ArrowUp'], ['ArrowLeft']])('%s moves to the previous option', (key) => {
    render(<Controlled initial="c" />);
    radios()[2].focus();
    fireEvent.keyDown(radios()[2], { key });
    expect(radios()[1]).toHaveAttribute('aria-checked', 'true');
    expect(radios()[1]).toHaveFocus();
  });

  it('wraps around at both ends', () => {
    render(<Controlled initial="d" />);
    radios()[3].focus();
    fireEvent.keyDown(radios()[3], { key: 'ArrowDown' });
    expect(radios()[0]).toHaveAttribute('aria-checked', 'true');
    expect(radios()[0]).toHaveFocus();
    fireEvent.keyDown(radios()[0], { key: 'ArrowUp' });
    expect(radios()[3]).toHaveAttribute('aria-checked', 'true');
    expect(radios()[3]).toHaveFocus();
  });

  it('Home and End go to the first and last option', () => {
    render(<Controlled initial="b" />);
    radios()[1].focus();
    fireEvent.keyDown(radios()[1], { key: 'End' });
    expect(radios()[3]).toHaveAttribute('aria-checked', 'true');
    expect(radios()[3]).toHaveFocus();
    fireEvent.keyDown(radios()[3], { key: 'Home' });
    expect(radios()[0]).toHaveAttribute('aria-checked', 'true');
    expect(radios()[0]).toHaveFocus();
  });

  it('Enter and Space choose the option in focus without moving', () => {
    render(<Controlled />);
    fireEvent.keyDown(radios()[2], { key: 'Enter' });
    expect(radios()[2]).toHaveAttribute('aria-checked', 'true');
    fireEvent.keyDown(radios()[1], { key: ' ' });
    expect(radios()[1]).toHaveAttribute('aria-checked', 'true');
  });

  it('ignores other keys', () => {
    const onSelect = vi.fn();
    render(<OptionList options={options} kind="radio" selectedValues={new Set()} onSelect={onSelect} focusable />);
    fireEvent.keyDown(radios()[0], { key: 'a' });
    fireEvent.keyDown(radios()[0], { key: 'Tab' });
    expect(onSelect).not.toHaveBeenCalled();
  });

  it('is not focusable or selectable while disabled', () => {
    render(<Controlled disabled />);
    expect(radios().every((r) => !r.hasAttribute('tabindex'))).toBe(true);
    fireEvent.click(radios()[1]);
    fireEvent.keyDown(radios()[1], { key: 'ArrowDown' });
    expect(radios().every((r) => r.getAttribute('aria-checked') === 'false')).toBe(true);
    expect(screen.getByRole('radiogroup')).toHaveAttribute('aria-disabled', 'true');
  });
});

describe('OptionList in its other uses', () => {
  it('a checkbox group keeps one Tab stop per option and does not take arrow keys', () => {
    const onSelect = vi.fn();
    render(<OptionList options={options} kind="checkbox" selectedValues={new Set()} onSelect={onSelect} focusable />);
    const boxes = screen.getAllByRole('checkbox');
    expect(boxes.map((b) => b.getAttribute('tabindex'))).toEqual(['0', '0', '0', '0']);
    fireEvent.keyDown(boxes[0], { key: 'ArrowDown' });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(boxes[1], { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('b');
  });

  it('a listbox (command palette) is not made focusable and does not take arrow keys', () => {
    const onSelect = vi.fn();
    render(<OptionList options={options} activeValue="a" selectedValues={new Set()} onSelect={onSelect} />);
    const rows = screen.getAllByRole('option');
    expect(rows.every((row) => !row.hasAttribute('tabindex'))).toBe(true);
    fireEvent.click(rows[2]);
    expect(onSelect).toHaveBeenCalledWith('c');
  });

  it('a focusable listbox still selects on Enter and ignores arrows', () => {
    const onSelect = vi.fn();
    render(<OptionList options={options} selectedValues={new Set()} onSelect={onSelect} focusable />);
    const rows = screen.getAllByRole('option');
    fireEvent.keyDown(rows[0], { key: 'ArrowDown' });
    expect(onSelect).not.toHaveBeenCalled();
    fireEvent.keyDown(rows[0], { key: 'Enter' });
    expect(onSelect).toHaveBeenCalledWith('a');
  });

  it('without onSelect it is a display-only list', () => {
    render(<OptionList options={options} kind="radio" selectedValues={new Set(['b'])} />);
    expect(screen.queryByRole('radio')).not.toBeInTheDocument();
    expect(screen.getAllByRole('listitem')).toHaveLength(4);
  });
});
