import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { SettingsContent, useProjectSettings } from './ProjectSettings';
import RepoSidebar from './RepoSidebar';
import UnitFormView from './UnitFormView';
import ProviderSection from './settings/ProviderSection';
import { AddRepositoryModal, EditRepositoryModal } from './settings/RepositoryModals';
import { HotkeyProvider } from '../hooks/useHotkeys';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  toast: vi.fn(),
  navigate: vi.fn(),
  data: {} as Record<string, unknown>,
}));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../hooks/useApi', () => ({
  useApi: (path: string | null) => ({ data: path ? mocks.data[path] ?? null : null, loading: false, refresh: vi.fn() }),
}));
vi.mock('../hooks/useAddWindowModal', () => ({ useAddWindowModal: () => ({ addWindowOpen: false, awResourceWarning: null }) }));
vi.mock('./workspace/AddWindowModal', () => ({ default: () => null }));
vi.mock('./ResourceWarningDialog', () => ({ default: () => null }));
vi.mock('../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [], loading: false, error: null }) }));
vi.mock('../hooks/useUnitTypes', () => ({ useUnitTypes: () => ({ unitTypes: [] }), findUnitType: () => undefined }));

/** `api()` resolves with the error body of a failed request; it does not throw. */
const REFUSED = { error: 'refused by the hub' };
const isRead = (options?: RequestInit) => !options?.method;

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  mocks.api.mockImplementation(async (path: string, options?: RequestInit) => {
    if (!isRead(options)) return REFUSED;
    if (path === '/workers/types') return ['claude'];
    return [];
  });
  mocks.data = {
    '/projects/1': { id: 1, name: 'demo', slug: 'demo', windows: [{ id: 7, serverName: 'local', tmuxTarget: 'a:b' }], repositories: [] },
    '/units/3': { id: 3, name: 'unit', unitType: 'x' },
    '/providers': [{ id: 'p1', name: 'P1', type: 'openai' }],
  };
});

const failureShown = () => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('refused by the hub'));

describe('project settings report a refused change', () => {
  const closeTab = vi.fn();
  const tabs = [{ id: 'terminal:local::w7.1', type: 'terminal' }] as never;
  const settings = () => renderHook(() => useProjectSettings(1, tabs, closeTab));

  it.each([
    ['saving the project', (s: ReturnType<typeof useProjectSettings>) => s.handleSave()],
    ['deleting the project', (s: ReturnType<typeof useProjectSettings>) => s.handleDelete()],
    ['removing a repository', (s: ReturnType<typeof useProjectSettings>) => s.handleRemoveRepo(2)],
    ['removing a window', (s: ReturnType<typeof useProjectSettings>) => s.handleRemoveWindow(7)],
    ['removing an environment', (s: ReturnType<typeof useProjectSettings>) => s.handleRemoveServer('local')],
  ])('%s', async (_name, run) => {
    const view = settings();
    await act(async () => { await run(view.result.current); });
    failureShown();
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(closeTab).not.toHaveBeenCalled();
  });

  it('saving an environment keeps the form open with what was typed', async () => {
    const view = settings();
    act(() => { view.result.current.setAddPsOpen(true); view.result.current.setPsServer('local'); view.result.current.setPsWorkDir('/srv/app'); });
    await act(async () => { await view.result.current.handleSaveServer(); });
    failureShown();
    expect(view.result.current.addPsOpen).toBe(true);
    expect(view.result.current.psWorkDir).toBe('/srv/app');
  });

  it('adding a secret', async () => {
    mocks.data['/projects/1/secrets'] = [{ name: 'TOKEN', createdAt: '2026-01-01' }];
    render(<SettingsContent settings={{ project: { id: 1, repositories: [], windows: [] }, servers: [], projectServers: [], section: 'secrets', refresh: vi.fn() } as never} />);
    const name = document.querySelector('input:not([type="password"])') as HTMLInputElement;
    const value = document.querySelector('input[type="password"], textarea') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'API_KEY' } });
    fireEvent.change(value, { target: { value: 'secret' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /actions\.add|settings\.secrets\.add/ })); });
    expect(screen.getByText(/refused by the hub/)).toBeInTheDocument();
    expect(name.value).toBe('API_KEY');
    expect(value.value).toBe('secret');
  });

  it('deleting a secret', async () => {
    mocks.data['/projects/1/secrets'] = [{ name: 'TOKEN', createdAt: '2026-01-01' }];
    render(<SettingsContent settings={{ project: { id: 1, repositories: [], windows: [] }, servers: [], projectServers: [], section: 'secrets', refresh: vi.fn() } as never} />);
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: /deleteSecretLabel/ })); });
    expect(mocks.api).toHaveBeenCalledWith('/projects/1/secrets/TOKEN', { method: 'DELETE' });
    expect(screen.getByText(/refused by the hub/)).toBeInTheDocument();
  });
});

it('the add-repository dialog stays open and keeps the URL', async () => {
  const onAdded = vi.fn();
  render(<HotkeyProvider><AddRepositoryModal open projectId={1} onAdded={onAdded} onClose={vi.fn()} /></HotkeyProvider>);
  const url = screen.getByRole('combobox') as HTMLInputElement;
  fireEvent.change(url, { target: { value: 'https://github.com/o/r.git' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.add' })); });
  failureShown();
  expect(onAdded).not.toHaveBeenCalled();
  expect(url.value).toBe('https://github.com/o/r.git');
});

it('passes the reused repository id from the manual add dialog', async () => {
  mocks.api.mockResolvedValue({ id: 42, reused: true });
  const onAdded = vi.fn();
  render(<HotkeyProvider><AddRepositoryModal open projectId={1} onAdded={onAdded} onClose={vi.fn()} /></HotkeyProvider>);
  fireEvent.change(screen.getByRole('combobox'), { target: { value: 'https://github.com/o/r.git' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.add' })); });
  expect(onAdded).toHaveBeenCalledWith(42);
});

it('saves metadata for an unchanged legacy git URL without trying to validate or replace it', async () => {
  mocks.api.mockResolvedValue({ ok: true });
  const onSaved = vi.fn();
  render(<HotkeyProvider><EditRepositoryModal open projectId={1} repository={{ id: 8, url: 'git://example.test/o/r', name: 'old', provider: 'other', owner: null, repoName: null }} onSaved={onSaved} onClose={vi.fn()} /></HotkeyProvider>);
  fireEvent.change(screen.getByPlaceholderText('repo.displayNamePlaceholder'), { target: { value: 'friendly name' } });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'common:actions.save' })); });
  expect(mocks.api).toHaveBeenCalledWith('/projects/1/repositories/8', { method: 'PUT', body: JSON.stringify({ name: 'friendly name', provider: 'other', owner: '', repo_name: '', clear_token: false }) });
  expect(JSON.parse(mocks.api.mock.calls.at(-1)?.[1].body as string)).not.toHaveProperty('url');
  expect(onSaved).toHaveBeenCalledOnce();
});

it('does not keep the owner and name of the previous URL when another one is typed', () => {
  render(<HotkeyProvider><EditRepositoryModal open projectId={1} repository={{ id: 8, url: 'https://github.com/o/r', name: 'n', provider: 'github', owner: 'o', repoName: 'r' }} onSaved={vi.fn()} onClose={vi.fn()} /></HotkeyProvider>);
  const url = () => screen.getByPlaceholderText('repo.repositoryUrlPlaceholder');
  const owner = () => screen.getByPlaceholderText('repo.ownerPlaceholder');
  fireEvent.change(url(), { target: { value: 'https://git.example.test/a/b' } });
  expect(owner()).toHaveValue('');
  fireEvent.change(url(), { target: { value: 'https://github.com/o/r' } });
  expect(owner()).toHaveValue('o');
});

it('removing a repository from the sidebar reports the refusal', async () => {
  render(<HotkeyProvider><RepoSidebar projectId={1} repositories={[{ id: 2, url: 'https://github.com/o/r' }]} selectedRepoId={null} onSelectRepo={vi.fn()} onRefresh={vi.fn()} /></HotkeyProvider>);
  await act(async () => { fireEvent.click(screen.getByTitle('common:actions.remove')); });
  failureShown();
});

describe('the unit form', () => {
  it.each(['edit', 'create'] as const)('stays on the form when saving is refused (%s)', async (mode) => {
    const onSaved = vi.fn();
    render(<UnitFormView mode={mode} unitId={mode === 'edit' ? 3 : undefined} onSaved={onSaved} onCancel={vi.fn()} />);
    const name = await screen.findByPlaceholderText('form.namePlaceholder') as HTMLInputElement;
    fireEvent.change(name, { target: { value: 'renamed' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: mode === 'edit' ? 'common:actions.save' : 'common:actions.create' })); });
    expect(screen.getByText(/refused by the hub/)).toBeInTheDocument();
    expect(onSaved).not.toHaveBeenCalled();
    expect(name.value).toBe('renamed');
  });

  it('stays on the form when deleting is refused', async () => {
    const onCancel = vi.fn();
    render(<UnitFormView mode="edit" unitId={3} onSaved={vi.fn()} onCancel={onCancel} />);
    await act(async () => { fireEvent.click(await screen.findByRole('button', { name: /actions\.delete|deleteUnit/ })); });
    expect(screen.getByText(/refused by the hub/)).toBeInTheDocument();
    expect(onCancel).not.toHaveBeenCalled();
  });
});

describe('LLM providers', () => {
  it('keeps the input and says why when adding is refused', async () => {
    render(<HotkeyProvider><ProviderSection layout="inline" /></HotkeyProvider>);
    const id = screen.getByPlaceholderText('e.g. openai, anthropic') as HTMLInputElement;
    fireEvent.change(id, { target: { value: 'mine' } });
    fireEvent.change(screen.getByPlaceholderText('e.g. OpenAI'), { target: { value: 'Mine' } });
    await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'providers.addProvider' })); });
    failureShown();
    expect(id.value).toBe('mine');
  });

  it('says why when deleting is refused', async () => {
    render(<HotkeyProvider><ProviderSection layout="inline" /></HotkeyProvider>);
    fireEvent.click(screen.getByRole('button', { name: 'common:actions.delete' }));
    const buttons = screen.getAllByRole('button', { name: 'common:actions.delete' });
    await act(async () => { fireEvent.click(buttons[buttons.length - 1]); });
    failureShown();
  });
});
