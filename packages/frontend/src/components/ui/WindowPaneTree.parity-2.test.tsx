import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { WindowPaneTree } from './WindowPaneTree';

const m = vi.hoisted(() => ({ api: vi.fn(async () => ({ ok: true })), confirm: vi.fn(async () => true) }));
vi.mock('../../api/client', () => ({ api: m.api }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => m.confirm }));
vi.mock('../terminal/OpenPaneForm', () => ({ OpenPaneForm: ({ onOpened }: { onOpened: () => void }) => <button onClick={onOpened}>open form</button> }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});

it('P0099: ペインの無い窓は「ペインなし」と出し、行の下に開くフォームと削除を出す', async () => {
  const win = { id: 7, serverName: 'local', tmuxTarget: 'main:w', windowType: 'terminal' };
  const sessionData = { local: [{ name: 'main', windows: [{ index: 0, name: 'w', windowId: 7, ref: '{"kind":"misao","workspace":"main","window":"w_1"}', panes: [] }] }] };
  const onWindowsChanged = vi.fn();
  render(<WindowPaneTree windows={[win] as never} sessionData={sessionData as never} onPaneClick={vi.fn()} onWindowsChanged={onWindowsChanged} />);
  expect(screen.getByText('windows.noPanes')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'terminal.paneUnavailable.openPane' }));
  fireEvent.click(screen.getByRole('button', { name: 'open form' }));
  expect(onWindowsChanged).toHaveBeenLastCalledWith('pane_opened', win);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'terminal.paneUnavailable.killWindow' })); });
  expect(m.confirm).toHaveBeenCalled();
  expect(m.api).toHaveBeenCalledWith('/windows/7/kill', { method: 'DELETE' });
  expect(onWindowsChanged).toHaveBeenLastCalledWith('window_deleted', win);
});
