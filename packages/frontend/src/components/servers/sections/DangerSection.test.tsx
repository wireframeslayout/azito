import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import DangerSection from './DangerSection';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: mocks.api }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../../../hooks/useServerDeletion', () => ({ useServerDeletion: () => ({ phase: 'idle', open: vi.fn() }) }));
vi.mock('./DeleteServerPanel', () => ({ DeleteServerPanel: () => null }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

it('says why the fingerprint was not reset and keeps the confirmation open', async () => {
  mocks.api.mockResolvedValue({ error: 'refused by the hub' });
  render(<DangerSection server={{ name: 's', type: 'agent' } as never} onDeleted={vi.fn()} />);
  fireEvent.click(screen.getByRole('button', { name: 'danger.resetFingerprint' }));
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.confirm' })); });
  expect(mocks.toast).toHaveBeenCalledWith('common:errors.deleteFailed refused by the hub');
  expect(screen.getByRole('button', { name: 'common:actions.confirm' })).toBeEnabled();
});
