import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { TerminalContainer } from './TerminalContainer';
import { HotkeyProvider } from '../hooks/useHotkeys';
import { ToastProvider } from '../hooks/useToast';
import type { RestartControl } from './messages/panel/MessagingDialog';

const mocks = vi.hoisted(() => ({
  api: vi.fn(),
  asked: {} as { number: string | null; restart: RestartControl },
  toggled: vi.fn(),
}));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(),
  useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('./messages/panel/useMessagingView', () => ({
  useMessagingView: (options: typeof mocks.asked) => {
    mocks.asked = options;
    return { button: null, menuItem: { label: 'messaging item', checkable: true, selected: false, onClick: mocks.toggled }, dialog: null };
  },
}));
vi.mock('./XTermView', () => ({ default: () => null }));
vi.mock('./chat/ChatReturnButton', () => ({ default: () => null }));
vi.mock('./transcript/WindowChatPanel', () => ({ default: () => null }));
vi.mock('../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 'local', defaultMux: 'tmux' }], statuses: {} }) }));
vi.mock('../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTabSwitcher: null }) }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../hooks/useAgentDefinitions', () => ({ useAgentDefinitions: () => ({ agents: [] }) }));

const window7 = { id: 7, ownerType: 'project', serverName: 'local', tmuxTarget: 'main:1', windowType: 'terminal' };
const show = (pane: number) => {
  globalThis.window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof globalThis.window.matchMedia;
  render(
    <ToastProvider><HotkeyProvider>
      <TerminalContainer serverName="local" target="w7" terminalRef={{ kind: 'windowId', serverName: 'local', windowId: 7, pane }} project={{ id: 1, name: 'P', windows: [window7] } as never} />
    </HotkeyProvider></ToastProvider>,
  );
};
const respawn = async (done: () => void) => { await act(async () => { mocks.asked.restart.respawn(done); }); };

beforeEach(() => { mocks.api.mockReset().mockResolvedValue({}); mocks.toggled.mockReset(); });

it.each([[1, 'W-7'], [2, null]])('asks about the window only from its first pane (pane %i)', (pane, number) => {
  show(pane);
  expect(mocks.asked.number).toBe(number);
});

it('tells the confirmation when the window was started again, and not when that failed', async () => {
  show(1);
  const done = vi.fn();
  mocks.api.mockResolvedValueOnce({ error: 'no such window' });
  await respawn(done);
  expect(done).not.toHaveBeenCalled();
  expect(mocks.asked.restart.error).toBe('no such window');
  mocks.api.mockResolvedValueOnce({ tmuxTarget: 'main:1' });
  await respawn(done);
  expect(done).toHaveBeenCalledTimes(1);
});

it('still tells it when the start was forced past the resource warning', async () => {
  show(1);
  const done = vi.fn();
  mocks.api.mockResolvedValueOnce({ error: 'insufficient_resources', resources: { ok: false, reasons: ['memory'], memAvailablePercent: 1, loadPerCore: 0, memAvailablePercentMin: 10, loadPerCoreMax: 2 } });
  await respawn(done);
  expect(done).not.toHaveBeenCalled();
  mocks.api.mockResolvedValueOnce({ tmuxTarget: 'main:1' });
  await act(async () => { fireEvent.click(screen.getByRole('button', { name: 'resourceWarning.respawnAnyway' })); });
  expect(done).toHaveBeenCalledTimes(1);
});

it('offers the item in the window status menu, which closes on it', async () => {
  show(1);
  const trigger = screen.getByRole('button', { name: 'windowStatus.title' });
  fireEvent.click(trigger);
  const item = screen.getByRole('menuitemcheckbox', { name: 'messaging item' });
  expect(item).not.toBeChecked();
  await act(async () => { fireEvent.click(item); });
  expect(mocks.toggled).toHaveBeenCalled();
  expect(screen.queryByRole('menuitemcheckbox')).toBeNull();
  expect(trigger).toHaveFocus();
});
