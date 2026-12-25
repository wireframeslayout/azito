import { render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { expect, it, vi } from 'vitest';
import BrowserDialog from './BrowserDialog';

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key }),
}));

const open = (type: 'confirm' | 'beforeunload') => {
  const onResponse = vi.fn();
  render(<><button>outside</button><BrowserDialog dialog={{ type, message: 'm', defaultValue: '' }} onResponse={onResponse} /></>);
  return onResponse;
};

it.each(['confirm', 'beforeunload'] as const)('Enter on the focused Cancel button cancels the %s dialog', async (type) => {
  const onResponse = open(type);
  screen.getByRole('button', { name: 'common:actions.cancel' }).focus();
  await userEvent.keyboard('{Enter}');
  expect(onResponse.mock.calls).toEqual([[false]]);
});

it('Enter on the focused OK button accepts once', async () => {
  const onResponse = open('confirm');
  screen.getByRole('button', { name: 'dialog.ok' }).focus();
  await userEvent.keyboard('{Enter}');
  expect(onResponse.mock.calls).toEqual([[true]]);
});

it.each([['nothing', null], ['a control outside the dialog', 'outside']])('Enter with %s focused still accepts', async (_name, label) => {
  const onResponse = open('confirm');
  if (label) screen.getByRole('button', { name: label }).focus();
  await userEvent.keyboard('{Enter}');
  expect(onResponse.mock.calls).toEqual([[true]]);
});
