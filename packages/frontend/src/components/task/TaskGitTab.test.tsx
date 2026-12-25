import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import TaskGitTab from './TaskGitTab';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../../api/client', () => ({ api: mocks.api }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../IssueImportModal', () => ({
  default: ({ open, onSelect }: { open: boolean; onSelect: (i: unknown, r: unknown) => void }) => (
    open ? <button onClick={() => onSelect({ number: 3, title: 'issue', body: '' }, { provider: 'github', owner: 'o', repoName: 'r' })}>pick</button> : null
  ),
}));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

it('keeps the chosen issue and says why when linking is refused', async () => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
    if (options?.method) return { error: 'refused by the hub' };
    if (path === '/projects/1') return { repositories: [{ id: 1, provider: 'github', owner: 'o', repoName: 'r', url: 'u' }] };
    return [];
  });
  const onRefresh = vi.fn();
  const { HotkeyProvider } = await import('../../hooks/useHotkeys');
  render(<HotkeyProvider><TaskGitTab task={{ id: 4, title: 't' } as never} projectId={1} onRefresh={onRefresh} /></HotkeyProvider>);
  await act(async () => {});
  fireEvent.click(screen.getByRole('button', { name: 'tasks:form.importFromGitHub' }));
  fireEvent.click(screen.getByRole('button', { name: 'pick' }));
  const confirm = screen.getAllByRole('button').find((b) => /link|overwrite|keep/i.test(b.textContent ?? ''))!;
  const label = confirm.textContent!;
  await act(async () => { fireEvent.click(confirm); });
  expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('refused by the hub'));
  expect(onRefresh).not.toHaveBeenCalled();
  expect(screen.getByRole('button', { name: label })).toBeInTheDocument();
});
