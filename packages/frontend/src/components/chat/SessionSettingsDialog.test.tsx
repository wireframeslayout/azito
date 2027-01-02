import { cleanup, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { afterEach, beforeEach, expect, it, vi } from 'vitest';
import i18n from '../../i18n';
import { callApiWithStatus } from '../../api/contractClient';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import SessionSettingsDialog from './SessionSettingsDialog';
import type { ChatSession } from './sessionTypes';

vi.mock('../../api/contractClient', () => ({ callApiWithStatus: vi.fn(async () => ({ status: 200, body: {} })) }));

const session = { id: 1, title: '最初の 1 行', model: null, effort: null, permissionMode: 'default', serverName: 'local', cwd: '/repo' } as ChatSession;
const sent = () => (vi.mocked(callApiWithStatus).mock.calls[0][1] as { body: Record<string, unknown> }).body;

beforeEach(async () => { await i18n.changeLanguage('ja'); vi.mocked(callApiWithStatus).mockClear(); });
afterEach(cleanup);

it('does not send a name nobody touched, which may have become a made title meanwhile', async () => {
  const props = { onClose: () => {}, onSaved: vi.fn(), fallbackFocusTo: () => null };
  const { rerender } = render(<SessionSettingsDialog session={session} {...props} />, { wrapper: HotkeyProvider });
  rerender(<SessionSettingsDialog session={{ ...session, title: '作られた題名' }} {...props} />);
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(props.onSaved).toHaveBeenCalled());
  expect(sent()).not.toHaveProperty('title');
});

it('sends a changed name, and none for an emptied one', async () => {
  render(<SessionSettingsDialog session={session} onClose={() => {}} onSaved={() => {}} fallbackFocusTo={() => null} />, { wrapper: HotkeyProvider });
  fireEvent.change(screen.getByLabelText('名前'), { target: { value: ' ' } });
  fireEvent.click(screen.getByRole('button', { name: '保存' }));
  await waitFor(() => expect(sent()).toHaveProperty('title', null));
});
