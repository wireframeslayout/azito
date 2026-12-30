import { useState } from 'react';
import { fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { StringListField } from './StringListField';

vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }) }));

function Form({ readOnly }: { readOnly?: boolean }) {
  const [rows, setRows] = useState([{ value: 'a' }, { value: 'a,b' }]);
  return <StringListField label="Args" rows={rows} onChange={setRows} newRow={() => ({ value: '' })} readOnly={readOnly} maxItems={3} maxLength={10} addLabel="add"
    itemLabel={(n) => `item ${n}`} removeLabel={(n) => `remove ${n}`} />;
}

const field = (n: number) => screen.getByRole<HTMLInputElement>('textbox', { name: `item ${n}` });
const press = (name: string) => fireEvent.click(screen.getByRole('button', { name }));

it('keeps repeats and commas, and moves the focus with what is added and removed', () => {
  render(<Form />);
  press('add');
  expect(field(3)).toHaveFocus();
  expect(screen.getByRole('button', { name: 'add' })).toBeDisabled();
  press('remove 1');
  expect([field(1).value, field(2).value]).toEqual(['a,b', '']);
  expect(field(1)).toHaveFocus();
  press('remove 2');
  press('remove 1');
  expect(screen.getByRole('button', { name: 'add' })).toHaveFocus();
});

it('changes nothing while read only, and lets the focus stay', () => {
  render(<Form readOnly />);
  field(1).focus();
  fireEvent.change(field(1), { target: { value: 'x' } });
  press('add');
  press('remove 1');
  expect([field(1).value, field(2).value]).toEqual(['a', 'a,b']);
  expect(screen.queryByRole('textbox', { name: 'item 3' })).toBeNull();
  expect(field(1)).toHaveAttribute('readonly');
  expect(field(1)).toBeEnabled();
});
