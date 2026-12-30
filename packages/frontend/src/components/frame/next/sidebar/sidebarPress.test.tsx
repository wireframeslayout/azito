import { act, fireEvent, render, screen } from '@testing-library/react';
import { createMemoryRouter, RouterProvider } from 'react-router-dom';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../../i18n';
import { aThread } from '../../../threads/testThreads';
import NextSidebar from './NextSidebar';

const mocks = vi.hoisted(() => ({
  threads: {} as object,
  openThread: vi.fn(),
  openChat: vi.fn(),
  dismiss: vi.fn(),
  clearHistory: vi.fn(),
  back: vi.fn(),
  search: vi.fn(),
  finished: [] as object[],
  chats: [] as object[],
}));
vi.mock('../../../../hooks/useThreads', () => ({ useThreads: () => mocks.threads }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => mocks.chats }));
vi.mock('../../../../hooks/useAgentActivity', () => {
  const activity = {
    entries: new Map(), get finishedEntries() { return mocks.finished; },
    dismissFinished: mocks.dismiss, clearSeenFinished: mocks.clearHistory, markFinishedSeen: () => {}, retention: { maxCount: 10 },
  };
  return { useAgentActivity: () => activity };
});
vi.mock('../../../../hooks/useWorkspaceCatalog', () => ({ useWorkspaceCatalog: () => ({ allProjects: [], allTasks: [] }) }));
vi.mock('../../../../hooks/useCrossProjectNavigation', () => ({ useCrossProjectNavigation: () => ({ openChat: mocks.openChat }) }));
vi.mock('../../../../hooks/useTerminalTargetOpener', () => ({ useOpenTerminalTarget: () => () => {} }));
vi.mock('../../../../hooks/useAuthSelf', () => ({ useAuthSelf: () => ({ loading: false }), useIsReadOnly: () => false }));
vi.mock('../../useReturnToCurrentFrame', () => ({ useReturnToCurrentFrame: () => mocks.back }));
vi.mock('../useOpenThread', () => ({ useOpenThread: () => mocks.openThread }));
vi.mock('../../../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('../../../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: () => {} }) }));

const ended = (id: number, seenAt: number) => ({ serverName: 'local', target: `s:${id}`, windowId: id, label: `past ${id}`, finishedAt: Date.now(), seenAt });
const button = (name: string | RegExp) => screen.getByRole('button', { name });
const threadRow = () => screen.getByRole('treeitem', { name: /thread 1/ });
const conversationRow = () => button(/talk/);
const removeButtons = () => screen.getAllByRole('button', { name: 'Remove from history' });
const clearButton = () => button('Clear history');
const everything = [mocks.openThread, mocks.openChat, mocks.dismiss, mocks.clearHistory, mocks.back, mocks.search];
const calls = () => everything.map((mock) => mock.mock.calls.length);

/** jsdom has no `PointerEvent`: a `MouseEvent` carries where the press was. */
const pointerDown = (element: Element) =>
  fireEvent(element, Object.assign(new MouseEvent('pointerdown', { bubbles: true, clientX: 10, clientY: 10 }), { pointerId: 1, isPrimary: true }));

/** Pressed on one element and, what was under the finger having moved, clicked on another. */
async function gesture(pressed: () => Element, lands: () => Element, travel = 0) {
  pointerDown(pressed());
  fireEvent.pointerUp(pressed(), { pointerId: 1 });
  await act(async () => { fireEvent.click(lands(), { clientX: 10, clientY: 10 + travel }); });
}

beforeEach(async () => {
  localStorage.clear();
  everything.forEach((mock) => mock.mockClear());
  mocks.threads = { threads: [aThread(1)], loaded: true, complete: true, stale: false, error: null, refresh: () => {} };
  mocks.chats = [{ id: 9, number: 9, taskId: null, projectId: 1, serverName: 'local', title: 'talk', owner: 'chat', windowId: null, activity: 'running', lastTurn: 'running', problem: null }];
  mocks.finished = [ended(1, 2), ended(2, 1)];
  await i18n.changeLanguage('en');
  render(<RouterProvider router={createMemoryRouter([{ path: '*', element: <NextSidebar onSearch={mocks.search} onAddEnvironment={() => {}} collapse={{ onCollapse: () => {}, ref: () => {} }} scrollTop={{ current: 0 }} /> }])} />);
});

describe('a press on the sidebar whose click lands on something else', () => {
  it.each([
    ['a conversation row, landing on a thread', conversationRow, threadRow, [0, 1, 0, 0, 0, 0]],
    ['"Back to the current screen", landing on a thread', () => button('Back to the current screen'), threadRow, [0, 0, 0, 0, 1, 0]],
    ['the first "×", landing on "Clear history"', () => removeButtons()[0], clearButton, [0, 0, 1, 0, 0, 0]],
    ['the second "×", landing on the first', () => removeButtons()[1], () => removeButtons()[0], [0, 0, 1, 0, 0, 0]],
    ['a thread, landing on the search button', threadRow, () => button('Search'), [1, 0, 0, 0, 0, 0]],
  ])('does what was pressed, once: %s', async (_name, pressed, lands, expected) => {
    await gesture(pressed, lands);
    expect(calls()).toEqual(expected);
  });

  it('removes the history row that was pressed, not the one landed on', async () => {
    await gesture(() => removeButtons()[1], () => removeButtons()[0]);
    expect(mocks.dismiss).toHaveBeenCalledWith('local', 's:2', 2, undefined);
  });

  it('does what was pressed when that moved and the click lands between the rows', async () => {
    const pressed = removeButtons()[1];
    const place = vi.spyOn(pressed, 'getBoundingClientRect').mockReturnValueOnce(new DOMRect(0, 10, 20, 20));
    place.mockReturnValue(new DOMRect(0, 50, 20, 20));
    await gesture(() => pressed, () => pressed.parentElement!);
    expect(calls()).toEqual([0, 0, 1, 0, 0, 0]);
  });

  it('does nothing when the finger left what it pressed, which is where it was', async () => {
    await gesture(() => removeButtons()[1], () => removeButtons()[1].parentElement!);
    expect(calls()).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('does nothing when the finger moved far', async () => {
    await gesture(() => removeButtons()[0], clearButton, 40);
    expect(calls()).toEqual([0, 0, 0, 0, 0, 0]);
  });

  it('leaves alone a click that no press came before, and one made with the keyboard', async () => {
    await act(async () => { fireEvent.click(clearButton()); });
    pointerDown(conversationRow());
    fireEvent.keyDown(button('Search'), { key: 'Enter' });
    await act(async () => { fireEvent.click(button('Search')); });
    expect(calls()).toEqual([0, 0, 0, 1, 0, 1]);
  });
});
