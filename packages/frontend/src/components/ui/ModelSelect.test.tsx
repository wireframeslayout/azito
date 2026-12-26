import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { ModelSelect } from './ModelSelect';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

const MODELS = [{ id: 'opus', label: 'Opus' }, { id: 'sonnet', label: 'Sonnet' }];

let current = '';
let valid = true;
/** The component as its forms use it: the value is the parent's. */
function Form({ initial, models = MODELS }: { initial: string; models?: typeof MODELS }) {
  const [value, setValue] = useState(initial);
  current = value;
  return (
    <>
      <ModelSelect models={models} value={value} onChange={setValue} onValidityChange={(ok) => { valid = ok; }} />
      <button onClick={() => setValue('sonnet')}>set from outside</button>
    </>
  );
}

const select = () => screen.getByRole<HTMLSelectElement>('combobox');
const input = () => screen.queryByLabelText<HTMLInputElement>('Custom model ID');
const choose = (value: string) => fireEvent.change(select(), { target: { value } });
const type = (value: string) => fireEvent.change(input()!, { target: { value } });

it.each(['', 'opus'])('opens the input for a custom ID from "%s" and keeps it open', (initial) => {
  render(<Form initial={initial} />);
  choose('__custom__');
  expect(select().value).toBe('__custom__');
  expect(input()!.value).toBe('');
  // Nothing typed yet: the form cannot be saved, and the value is still what it was.
  expect(valid).toBe(false);
  expect(current).toBe(initial);
  type('claude-x-1');
  expect(current).toBe('claude-x-1');
  expect(input()!.value).toBe('claude-x-1');
  expect(valid).toBe(true);
});

it('goes back and forth between the default, a listed model and a custom ID', () => {
  render(<Form initial="opus" />);
  choose('__custom__');
  type('claude-x-1');
  choose('sonnet');
  expect([current, input()]).toEqual(['sonnet', null]);
  choose('__custom__');
  expect(input()!.value).toBe('');
  // Back to the model that is still the value, without typing anything.
  choose('sonnet');
  expect([current, select().value, input(), valid]).toEqual(['sonnet', 'sonnet', null, true]);
  choose('');
  expect([current, input()]).toEqual(['', null]);
});

it('shows a saved ID that is not listed, and lets it be emptied and written again', () => {
  render(<Form initial="my-model" />);
  expect(select().value).toBe('__custom__');
  expect(input()!.value).toBe('my-model');
  type('');
  expect(input()!.value).toBe('');
  expect(valid).toBe(false);
  type('other-model');
  expect(current).toBe('other-model');
});

it('keeps the input while the ID being typed passes through a listed one', () => {
  render(<Form initial="my-model" />);
  type('opus');
  expect(input()!.value).toBe('opus');
  type('opus-x');
  expect(current).toBe('opus-x');
});

it('leaves the custom input when the value is changed from outside', () => {
  render(<Form initial="opus" />);
  choose('__custom__');
  fireEvent.click(screen.getByRole('button', { name: 'set from outside' }));
  expect([select().value, input()]).toEqual(['sonnet', null]);
});

it('shows a listed model once the list arrives after the value', () => {
  const view = render(<Form initial="opus" models={[]} />);
  view.rerender(<Form initial="opus" />);
  expect([select().value, input()]).toEqual(['opus', null]);
});
