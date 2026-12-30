import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, expect, it } from 'vitest';
import i18n from '../i18n';
import { ConfirmProvider, useConfirm } from './useConfirm';
import { HotkeyProvider } from './useHotkeys';

let ask: ReturnType<typeof useConfirm>;
function Asker() {
  ask = useConfirm();
  return null;
}
const mount = () => render(<HotkeyProvider><ConfirmProvider><Asker /></ConfirmProvider></HotkeyProvider>);
/** The next dialog opens a tick after the answered one has gone. */
const press = async (name: string) => {
  await act(async () => { fireEvent.click(screen.getByRole('button', { name })); });
  await act(async () => { await new Promise((resolve) => setTimeout(resolve)); });
};

beforeEach(async () => { await i18n.changeLanguage('en'); });
afterEach(cleanup);

it('shows one question at a time in the order asked, and answers each with its own answer', async () => {
  mount();
  const answers: [string, boolean][] = [];
  await act(async () => {
    void ask({ title: 'first' }).then((ok) => answers.push(['first', ok]));
    void ask({ title: 'second' }).then((ok) => answers.push(['second', ok]));
  });
  expect(screen.getByRole('alertdialog', { name: 'first' })).toBeInTheDocument();
  expect(screen.queryByText('second')).toBeNull();
  expect(answers).toEqual([]);
  await press('Confirm');
  expect(screen.getByRole('alertdialog', { name: 'second' })).toBeInTheDocument();
  await press('Cancel');
  expect(screen.queryByRole('alertdialog')).toBeNull();
  expect(answers).toEqual([['first', true], ['second', false]]);
});

it('answers no to everything still asked when the screen goes away', async () => {
  const view = mount();
  let answers!: Promise<boolean[]>;
  await act(async () => { answers = Promise.all([ask({ title: 'first' }), ask({ title: 'second' })]); });
  view.unmount();
  await expect(answers).resolves.toEqual([false, false]);
});

it('puts the focus in each dialog, also one asked for as the one before is answered', async () => {
  render(<HotkeyProvider><ConfirmProvider><Asker /><button type="button">opener</button></ConfirmProvider></HotkeyProvider>);
  screen.getByRole('button', { name: 'opener' }).focus();
  await act(async () => {
    void ask({ title: 'first' }).then(() => ask({ title: 'third' }));
    void ask({ title: 'second' });
  });
  for (const title of ['first', 'second', 'third']) {
    expect(screen.getByRole('alertdialog', { name: title })).toContainElement(document.activeElement as HTMLElement);
    await press('Confirm');
  }
  expect(screen.getByRole('button', { name: 'opener' })).toHaveFocus();
});
