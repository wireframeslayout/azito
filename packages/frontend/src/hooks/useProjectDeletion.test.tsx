import { act, cleanup, fireEvent, render, screen } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { ProjectDeletionProvider, useProjectDeletion } from './useProjectDeletion';
import { HotkeyProvider } from './useHotkeys';

const mocks = vi.hoisted(() => ({
  apiWithStatus: vi.fn(), toast: vi.fn(), navigate: vi.fn(), openChat: vi.fn(), openTerminal: vi.fn(),
}));
vi.mock('../api/client', () => ({ api: vi.fn(), apiWithStatus: mocks.apiWithStatus }));
vi.mock('react-router-dom', () => ({ useNavigate: () => mocks.navigate }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string; number?: number }) => [key, options?.error, options?.number].filter(Boolean).join(' ');
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('./useConfirmWithAutomations', () => ({ useConfirmWithAutomations: () => async () => true }));
vi.mock('./useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: mocks.openChat, openTerminal: mocks.openTerminal }) }));

const conversation = (more: Record<string, unknown>) => ({
  sessionId: 5, number: 12, title: 'Fix', threadId: 3, serverName: 'far', windowId: null, windowName: null, reason: 'unreachable', detail: 'timeout', ...more,
});

function Delete() {
  const { deleteProject, deletingId } = useProjectDeletion();
  return <button onClick={() => void deleteProject(1)}>{deletingId === 1 ? 'deleting' : 'delete'}</button>;
}

const press = async (name: string) => { await act(async () => { fireEvent.click(screen.getByRole('button', { name })); }); };
const start = async () => {
  render(<HotkeyProvider><ProjectDeletionProvider><Delete /></ProjectDeletionProvider></HotkeyProvider>);
  await press('delete');
};
const sent = () => mocks.apiWithStatus.mock.calls.map(([, options]) => JSON.parse((options as { body: string }).body));

beforeEach(() => {
  vi.clearAllMocks();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
});
afterEach(cleanup);

describe('deleting a project', () => {
  it('leaves at once when nothing stays behind', async () => {
    mocks.apiWithStatus.mockResolvedValue({ status: 200, body: { ok: true } });

    await start();

    expect(mocks.navigate).toHaveBeenCalledWith('/', { replace: true });
  });

  it('says what stays on the servers, and leaves once that is closed', async () => {
    mocks.apiWithStatus.mockResolvedValue({ status: 200, body: { ok: true, leftBehind: {
      worktrees: [], conversations: [], unitPlaces: [{ threadId: 3, kind: 'window', serverName: 'local', place: 'g2-3', checked: true }],
    } } });

    await start();

    expect(screen.getByText('g2-3')).toBeTruthy();
    expect(mocks.navigate).not.toHaveBeenCalled();
    await press('common:actions.close');
    expect(mocks.navigate).toHaveBeenCalledWith('/', { replace: true });
  });

  it('offers to delete without checking only for a server that cannot be reached', async () => {
    mocks.apiWithStatus
      .mockResolvedValueOnce({ status: 409, body: { error: 'no', code: 'conversations_unreachable', conversations: [conversation({})] } })
      .mockResolvedValue({ status: 200, body: { ok: true } });

    await start();
    await press('settings.danger.refused.deleteWithoutChecking');

    expect(sent()).toEqual([{ evenIfUnreachable: false }, { evenIfUnreachable: true }]);
    expect(mocks.navigate).toHaveBeenCalledWith('/', { replace: true });
  });

  it('leads to the conversation and the terminal that hold it', async () => {
    mocks.apiWithStatus.mockResolvedValue({ status: 409, body: {
      error: 'no', code: 'conversations_still_running', conversations: [conversation({ reason: 'in_terminal', windowId: 9 })],
    } });

    await start();
    expect(screen.queryByRole('button', { name: 'settings.danger.refused.deleteWithoutChecking' })).toBeNull();
    await press('settings.danger.refused.openTerminal');
    expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'far', windowId: 9, target: '' }, 1);
    await press('delete');
    await press('settings.danger.refused.openChat');
    expect(mocks.openChat).toHaveBeenCalledWith(1, 5, 'Fix');
    expect(mocks.navigate).not.toHaveBeenCalled();
  });

  it('says it is deleted and closes the project\'s tab when nothing stays behind', async () => {
    mocks.apiWithStatus.mockResolvedValue({ status: 200, body: { ok: true } });
    const closed = vi.fn();
    window.addEventListener('azito:project-deleted', closed);

    await start();

    expect(mocks.toast).toHaveBeenCalledWith('settings.danger.deleted');
    expect(closed).toHaveBeenCalledWith(expect.objectContaining({ detail: 1 }));
    window.removeEventListener('azito:project-deleted', closed);
  });

  it('leads to the terminal of a stopped start whose window did not close', async () => {
    mocks.apiWithStatus.mockResolvedValue({ status: 409, body: {
      error: 'no', code: 'start_not_stopped', conversations: [], windows: [{ threadId: 3, serverName: 'local', windowName: 'g2-3', windowId: 8 }],
    } });

    await start();
    await press('settings.danger.refused.openTerminal');

    expect(mocks.openTerminal).toHaveBeenCalledWith({ serverName: 'local', windowId: 8, target: '' }, 1);
  });

  it('reports another refusal and stays', async () => {
    mocks.apiWithStatus.mockResolvedValue({ status: 500, body: { error: 'refused by the hub' } });

    await start();

    expect(mocks.toast).toHaveBeenCalledWith('common:errors.deleteFailed refused by the hub', { error: true });
    expect(mocks.navigate).not.toHaveBeenCalled();
    expect(screen.getByRole('button', { name: 'delete' })).toBeTruthy();
  });
});
