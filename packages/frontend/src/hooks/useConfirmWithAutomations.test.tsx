import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { setReadableRoutes } from '../api/readScope';
import { ConfirmProvider } from './useConfirm';
import { HotkeyProvider } from './useHotkeys';
import { AUTOMATIONS_TIMEOUT_MS, useConfirmWithAutomations, type AutomationsAffected } from './useConfirmWithAutomations';

const fetched = vi.fn<typeof fetch>();
vi.stubGlobal('fetch', fetched);

afterEach(() => {
  vi.useRealTimers();
  fetched.mockReset();
  setReadableRoutes(null);
});

const answer = (status: number, body: unknown) => new Response(JSON.stringify(body), { status });

function Ask({ affected }: { affected: AutomationsAffected }) {
  const confirm = useConfirmWithAutomations();
  return <button type="button" onClick={() => { void confirm({ title: 'Sure?', message: 'Base text' }, affected); }}>ask</button>;
}

const ask = (affected: AutomationsAffected = { effect: 'deleted', projectId: 3 }) => {
  render(<HotkeyProvider><ConfirmProvider><Ask affected={affected} /></ConfirmProvider></HotkeyProvider>);
  fireEvent.click(screen.getByRole('button', { name: 'ask' }));
};
const dialog = () => screen.getByRole('alertdialog');
/** The dialog's text once it has stopped looking. */
const dialogText = async () => {
  await waitFor(() => expect(dialog().textContent).not.toMatch(/Checking|確かめています/));
  return dialog().textContent;
};

describe('useConfirmWithAutomations', () => {
  it('names what goes with it, and asks once for two presses', async () => {
    fetched.mockResolvedValue(answer(200, { automations: [{ name: 'Nightly' }, { name: 'Issues' }] }));
    ask();
    fireEvent.click(screen.getByRole('button', { name: 'ask' }));
    expect(await dialogText()).toContain('Nightly\nIssues');
    expect(fetched).toHaveBeenCalledTimes(1);
    expect(String(fetched.mock.calls[0][0])).toContain('/automations?projectId=3');
  });

  it('says nothing when there is none', async () => {
    fetched.mockResolvedValue(answer(200, { automations: [] }));
    ask({ effect: 'off', threadId: 5 });
    expect(await dialogText()).not.toMatch(/automation|オートメーション/i);
  });

  it.each([
    ['an error', () => Promise.resolve(answer(500, { error: 'x' }))],
    ['no answer', () => Promise.reject(new TypeError('offline'))],
  ])('says it could not check after %s, and still asks', async (_name, respond) => {
    fetched.mockImplementation(respond);
    ask();
    expect(await dialogText()).toMatch(/Could not check|確かめられません/);
  });

  it('opens at once, lets the person answer while looking, and gives up looking after a while', async () => {
    vi.useFakeTimers();
    fetched.mockImplementation(() => new Promise(() => {}));
    ask();
    await act(async () => {});
    expect(dialog().textContent).toMatch(/Checking|確かめています/);
    expect(screen.getByRole('button', { name: /^(Confirm|確認)$/ })).toBeEnabled();
    await act(async () => { await vi.advanceTimersByTimeAsync(AUTOMATIONS_TIMEOUT_MS); });
    expect(dialog().textContent).toMatch(/Could not check|確かめられません/);
    expect(dialog().textContent).not.toMatch(/Checking|確かめています/);
  });

  it('does not ask the hub on a device that only reads', async () => {
    setReadableRoutes(['/api/tasks']);
    ask();
    expect(await dialogText()).toContain('Base text');
    expect(fetched).not.toHaveBeenCalled();
  });
});
