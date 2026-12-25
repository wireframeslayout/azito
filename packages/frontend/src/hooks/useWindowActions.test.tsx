import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useWindowActions } from './useWindowActions';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string; reasons?: string }) => { const detail = options?.error ?? options?.reasons; return detail ? `${key} ${detail}` : key; };
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));

const refresh = vi.fn();
const closeTab = vi.fn();
const tabs = [{ id: 'terminal:local::w7.1', type: 'terminal', serverName: 'local', terminalRef: { kind: 'windowId', serverName: 'local', windowId: 7, pane: 1 } }] as never;
const setup = () => renderHook(() => useWindowActions('1', refresh, {
  showContextMenu: vi.fn(), showContextMenuAt: vi.fn(), findTaskByTarget: () => null, openTask: vi.fn(), tabs, closeTab,
}));
type Actions = ReturnType<typeof setup>['result']['current'];

beforeEach(() => {
  vi.clearAllMocks();
  mocks.api.mockResolvedValue({ error: 'refused by the hub' });
  vi.stubGlobal('prompt', () => 'new name');
});

const failureShown = () => expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('refused by the hub'));

describe('a window change the hub refuses is reported', () => {
  it.each<[string, (a: Actions) => Promise<unknown>]>([
    ['renaming the label', (a) => a.handleRenameLabel({ id: 7 })],
    ['renaming a registered window', (a) => a.handleRenameWindow('local', 's:w', 'old', 7)],
    ['renaming a window by ref', (a) => a.handleRenameWindow('local', 's:w', 'old', undefined, 'ref')],
    ['renaming a window by target', (a) => a.handleRenameWindow('local', 's:w', 'old')],
    ['renaming a pane', (a) => a.handleRenamePane('local', 's:w.1', 'old', 7, 1)],
    ['putting a window to sleep', (a) => a.handleSleepWindow(7)],
  ])('%s', async (_name, run) => {
    const view = setup();
    await act(async () => { await run(view.result.current); });
    failureShown();
  });

  it.each<[string, (a: Actions) => unknown]>([
    ['detaching', (a) => a.handleDetachWindow(7)],
    ['deleting a window', (a) => a.handleDeleteWindow('local', 's:w', 7)],
    ['deleting a pane', (a) => a.getWindowMenuItems({ id: 7, serverName: 'local', tmuxTarget: 's:w' }, { online: true, windowName: 'w', paneTarget: 's:w.1', paneOrdinal: 1, paneTitle: 'pane' })
      .find((item) => item.label === 'windows.deletePane')!.onClick()],
  ])('%s: closes the dialog and no tab', async (_name, run) => {
    const view = setup();
    await act(async () => { await run(view.result.current); });
    await act(async () => { await view.result.current.confirmDialog!.onConfirm(); });
    failureShown();
    expect(view.result.current.confirmDialog).toBeNull();
    expect(view.result.current.windowActionLoading).toBe(false);
    expect(closeTab).not.toHaveBeenCalled();
  });
});

it('says what happened when the window was renamed but its label was not saved, and reads the list again', async () => {
  mocks.api.mockResolvedValue({ error: 'Window renamed, but saving its label failed' });
  const view = setup();
  await act(async () => { await view.result.current.handleRenameWindow('local', 's:w', 'old', 7); });
  expect(mocks.toast.mock.calls).toEqual([['windows.renamedLabelNotSaved']]);
  expect(refresh).toHaveBeenCalled();
});

it('says which panes did not come back when a window was made again without them', async () => {
  mocks.api.mockResolvedValue({ ok: true, tmuxTarget: 's:w', windowId: 7, notRestored: ['pane 2 of 2: no space for new pane'] });
  const view = setup();
  await act(async () => { await view.result.current.handleRespawnWindow(7); });
  expect(mocks.toast).toHaveBeenCalledWith(expect.stringContaining('no space for new pane'));
});
