import { act, fireEvent, render, screen } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { SettingsContent, useProjectSettings } from './ProjectSettings';
import { ProjectDeletionProvider } from '../hooks/useProjectDeletion';

const mocks = vi.hoisted(() => ({ api: vi.fn(), apiWithStatus: vi.fn(), confirm: vi.fn(async (_options: { message?: string; later?: Promise<string> }) => false), data: {} as Record<string, unknown> }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: mocks.apiWithStatus }));
vi.mock('react-router-dom', async (importOriginal) => ({ ...await importOriginal<typeof import('react-router-dom')>(), useNavigate: () => vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => mocks.confirm }));
vi.mock('../hooks/useApi', () => ({
  useApi: (path: string | null) => ({ data: path ? mocks.data[path] ?? null : null, loading: false, refresh: vi.fn() }),
}));
vi.mock('../hooks/useAddWindowModal', () => ({ useAddWindowModal: () => ({ addWindowOpen: false, awResourceWarning: null }) }));
vi.mock('./workspace/AddWindowModal', () => ({ default: () => null }));
vi.mock('./ResourceWarningDialog', () => ({ default: () => null }));
vi.mock('../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: vi.fn(), openTerminal: vi.fn() }) }));

function Screen({ section = 'general' }: { section?: 'general' | 'danger' }) {
  const settings = useProjectSettings(1, [] as never, vi.fn());
  return <><SettingsContent settings={{ ...settings, section }} /><button onClick={() => void settings.handleSave()}>save-now</button></>;
}

it('P0730: 「Unit のプロンプト」を書いて保存すると sidekick_prompt を送る', async () => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.data = { '/projects/1': { id: 1, name: 'demo', slug: 'demo', windows: [], repositories: [], sidekickPrompt: 'old' } };
  mocks.api.mockImplementation(async (_path: string, o?: RequestInit) => (o?.method ? { ok: true } : []));
  await act(async () => { render(<Screen />); });
  const box = screen.getByPlaceholderText('general.unitPromptPlaceholder');
  expect(box).toHaveValue('old');
  fireEvent.change(box, { target: { value: 'always write tests' } });
  await act(async () => { fireEvent.click(screen.getByText('save-now')); });
  const [path, options] = mocks.api.mock.calls.find(([, o]) => o?.method === 'PUT')!;
  expect(path).toBe('/projects/1');
  expect(JSON.parse(options.body)).toMatchObject({ sidekick_prompt: 'always write tests' });
});

it('names the automations that deleting the project would delete, and deletes nothing when the person says no', async () => {
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.data = { '/projects/1': { id: 1, name: 'demo', slug: 'demo', windows: [], repositories: [] } };
  mocks.api.mockReset().mockImplementation(async () => []);
  mocks.apiWithStatus.mockResolvedValue({ status: 200, body: { automations: [{ name: 'Nightly' }] } });
  await act(async () => { render(<ProjectDeletionProvider><Screen section="danger" /></ProjectDeletionProvider>); });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'settings.danger.deleteProject' })); });
  expect(mocks.apiWithStatus.mock.calls[0][0]).toBe('/automations?projectId=1');
  await expect(mocks.confirm.mock.calls[0][0].later).resolves.toBe('settings.danger.deleteConfirmMessage\n\nautomationNotice.deleted');
  expect(mocks.api.mock.calls.filter(([, options]) => options?.method === 'DELETE')).toEqual([]);
});
