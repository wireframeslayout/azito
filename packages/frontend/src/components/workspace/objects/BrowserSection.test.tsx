import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import BrowserSection from './BrowserSection';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../../../api/client', () => ({ api: mocks.api }));
vi.mock('../../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

beforeEach(() => vi.clearAllMocks());

it.each([
  ['the hub refuses', () => Promise.resolve({ error: 'agent_close_group_failed', message: 'agent is offline' })],
  ['no answer arrives', () => Promise.reject(new Error('agent is offline'))],
])('says why a shared browser could not be closed (%s)', async (_name, answer) => {
  mocks.api.mockImplementation(answer);
  const onRefresh = vi.fn();
  render(<BrowserSection browsers={[{ serverName: 'local', groupId: 'g', primaryUrl: null, pageCount: 1 } as never]} errors={{}}
    activeTabId={null} tabs={[]} closeTab={vi.fn()} openBrowser={vi.fn()} onRefresh={onRefresh} />);
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'objects.closeBrowserGroup' })); });
  expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('agent is offline'));
  expect(screen.getByRole('button', { name: 'objects.closeBrowserGroup' })).toBeEnabled();
});
