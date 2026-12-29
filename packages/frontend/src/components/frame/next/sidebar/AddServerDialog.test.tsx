import { act, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import '../../../../i18n';
import i18n from 'i18next';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import AddServerDialog from './AddServerDialog';

const refresh = vi.hoisted(() => vi.fn(async () => {}));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ refresh }) }));
vi.mock('../../../../hooks/useHealth', () => ({ useHealth: () => ({}) }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));

afterEach(() => vi.useRealTimers());

it('fetches nothing on a timer, also after it was closed', async () => {
  vi.useFakeTimers();
  await i18n.changeLanguage('en');
  render(<HotkeyProvider><AddServerDialog openRequest={1} /></HotkeyProvider>);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'Cancel' })); });
  expect(screen.queryByRole('dialog')).not.toBeInTheDocument();
  await act(async () => { await vi.advanceTimersByTimeAsync(180_000); });
  expect(refresh).not.toHaveBeenCalled();
});
