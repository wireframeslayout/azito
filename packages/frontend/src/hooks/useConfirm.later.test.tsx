import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { expect, it } from 'vitest';
import '../i18n';
import { ConfirmProvider, useConfirm } from './useConfirm';
import { HotkeyProvider } from './useHotkeys';

it('keeps what a dialog was told when the answer of one closed before it comes after', async () => {
  const tell: Record<string, (message: string) => void> = {};
  function Ask({ name }: { name: string }) {
    const confirm = useConfirm();
    const later = () => new Promise<string>((resolve) => { tell[name] = resolve; });
    return <button type="button" onClick={() => { void confirm({ title: name, message: `${name} looking`, later: later() }); }}>{`ask ${name}`}</button>;
  }
  render(<HotkeyProvider><ConfirmProvider><Ask name="first" /><Ask name="second" /></ConfirmProvider></HotkeyProvider>);

  fireEvent.click(screen.getByRole('button', { name: 'ask first' }));
  fireEvent.click(screen.getByRole('button', { name: /cancel|キャンセル/i }));
  fireEvent.click(screen.getByRole('button', { name: 'ask second', hidden: true }));
  await waitFor(() => expect(screen.getByRole('alertdialog').textContent).toContain('second looking'));
  await act(async () => tell.second('second told'));
  await act(async () => tell.first('first told'));

  expect(screen.getByRole('alertdialog').textContent).toContain('second told');
});
