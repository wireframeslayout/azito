import { act, fireEvent, render, screen } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { TerminalContainer } from './TerminalContainer';
import { HotkeyProvider } from '../hooks/useHotkeys';
import { ToastProvider } from '../hooks/useToast';

vi.mock('react-i18next', async (importOriginal) => ({
  ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }),
}));
vi.mock('./XTermView', () => ({ default: () => null }));
vi.mock('./WindowStatusDropdown', async (importOriginal) => ({ ...await importOriginal<typeof import('./WindowStatusDropdown')>(), WindowStatusDropdown: () => null }));
vi.mock('./chat/ChatReturnButton', () => ({ default: () => null }));
vi.mock('./chat/MoveToChatDialog', () => ({ default: ({ target }: { target: { windowId: number } }) => <div role="dialog">{target.windowId}</div> }));
vi.mock('./transcript/WindowChatPanel', () => ({ default: () => <div data-testid="look-only-chat" /> }));
vi.mock('../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [{ name: 'local', defaultMux: 'tmux' }], statuses: {} }) }));
vi.mock('../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ onOpenTabSwitcher: null }) }));
vi.mock('../hooks/useIsMobile', () => ({ useIsMobile: () => false }));

const container = (window: object) => {
  const project = { id: 1, name: 'P', windows: [{ id: 7, projectId: 1, ownerType: 'project', serverName: 'local', tmuxTarget: 'main:1', windowType: 'agent', ...window }] } as never;
  return <ToastProvider><HotkeyProvider><TerminalContainer serverName="local" target="w7" terminalRef={{ kind: 'windowId', serverName: 'local', windowId: 7, pane: 1 }} project={project} /></HotkeyProvider></ToastProvider>;
};
const view = (window: object) => render(container(window));
const press = (name: string, role = 'button') => act(async () => { fireEvent.click(screen.getByRole(role, { name })); });

beforeEach(() => { localStorage.clear(); });

it('does not move a window that is only remembered as a chat, and offers to', async () => {
  localStorage.setItem('azito.windowView.7', 'chat');
  view({ movableToChat: true });

  expect(screen.getByTestId('look-only-chat')).toBeTruthy();
  expect(screen.queryByRole('dialog')).toBeNull();
  await press('terminal.moveToChat');
  expect(screen.getByRole('dialog')).toBeTruthy();
});

it('moves on a press of "chat" where the hub says the window can be moved', async () => {
  view({ movableToChat: true });

  await press('terminal.viewMode.chat', 'tab');

  expect(screen.getByRole('dialog')).toBeTruthy();
  expect(screen.queryByTestId('look-only-chat')).toBeNull();
});

it('only changes what is shown for any other window', async () => {
  view({ movableToChat: false });

  await press('terminal.viewMode.chat', 'tab');

  expect(screen.queryByRole('dialog')).toBeNull();
  expect(screen.getByTestId('look-only-chat')).toBeTruthy();
});

it('keeps the dialog when the project is read again while the move is under way', async () => {
  localStorage.setItem('azito.windowView.7', 'chat');
  const shown = view({ movableToChat: true });
  await press('terminal.moveToChat');

  shown.rerender(container({ movableToChat: false }));

  expect(screen.getByRole('dialog').textContent).toBe('7');
});
