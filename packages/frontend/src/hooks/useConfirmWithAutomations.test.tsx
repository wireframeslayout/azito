import { fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, describe, expect, it, vi } from 'vitest';
import '../i18n';
import { setReadableRoutes } from '../api/readScope';
import { ConfirmProvider } from './useConfirm';
import { HotkeyProvider } from './useHotkeys';
import { useConfirmWithAutomations, type AutomationsAffected } from './useConfirmWithAutomations';

const fetched = vi.fn<typeof fetch>();
vi.stubGlobal('fetch', fetched);

afterEach(() => {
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
const dialogText = async () => (await screen.findByRole('alertdialog')).textContent;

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

  it('does not ask the hub on a device that only reads', async () => {
    setReadableRoutes(['/api/tasks']);
    ask();
    await waitFor(() => expect(screen.getByRole('alertdialog')).toBeTruthy());
    expect(fetched).not.toHaveBeenCalled();
  });
});
