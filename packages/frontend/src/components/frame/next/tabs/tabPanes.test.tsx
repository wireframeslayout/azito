import { act, createEvent, fireEvent, render, screen, within } from '@testing-library/react';
import { useState } from 'react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import i18n from 'i18next';
import '../../../../i18n';
import { ConfirmProvider } from '../../../../hooks/useConfirm';
import { HotkeyProvider } from '../../../../hooks/useHotkeys';
import TabPanes from './TabPanes';
import { TABS_KEY } from './tabsStorage';
import { useNextTabs, type NextTabs } from './useNextTabs';

const mocks = vi.hoisted(() => ({ width: 1000, resized: new Set<() => void>(), setActiveTabId: vi.fn(), setWatchedThreadId: vi.fn() }));

vi.mock('../../../../hooks/useAuthSelf', () => ({ useIsReadOnly: () => false }));
vi.mock('../../../threads/ThreadView', () => ({ default: () => null }));
vi.mock('../../../../hooks/useServerStatuses', () => ({ useServerStatuses: () => ({ servers: [], serversLoaded: false }) }));
vi.mock('../../../../hooks/useWorkspaceTargets', () => ({ useWorkspaceTargets: () => ({ setActiveTabId: mocks.setActiveTabId, setWatchedThreadId: mocks.setWatchedThreadId }) }));
vi.mock('../../../../hooks/useWorkspaceCatalog', () => {
  const value = { allProjects: [], allTasks: [], projectsLoaded: true, error: null };
  return { useWorkspaceCatalog: () => value };
});
vi.mock('../../../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../../../hooks/useChatSessions', () => ({ useChatSessions: () => [] }));
vi.mock('../../../StorageFilePreview', () => ({
  default: function Editor({ originalName, onDirtyChange }: { originalName: string; onDirtyChange: (dirty: boolean) => void }) {
    const [value, setValue] = useState('');
    if (value === 'crash') throw new Error('broken');
    return <input aria-label={`edit ${originalName}`} value={value} onChange={(e) => { setValue(e.target.value); onDirtyChange(e.target.value !== ''); }} />;
  },
}));

const id = (name: string) => `storage-file:1:${name}`;
const entry = (name: string) => ({ id: id(name), kind: 'storage-file', title: name, openerId: null, data: { projectId: 1, filename: name, originalName: name } });

let tabs: NextTabs;
function Screen() {
  tabs = useNextTabs(false);
  return <TabPanes tabs={tabs} />;
}
const view = () => <HotkeyProvider><ConfirmProvider><Screen /></ConfirmProvider></HotkeyProvider>;
function mount(...names: string[]) {
  localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: names.map(entry), activeId: id(names[0]) }));
  return render(view());
}

const tab = (name: string) => screen.getByRole('tab', { name: new RegExp(`^${name}`) });
const rows = () => screen.getAllByRole('tablist').map((list) => within(list).getAllByRole('tab').map((t) => t.getAttribute('title')));
const input = (name: string) => document.querySelector<HTMLInputElement>(`input[aria-label="edit ${name}"]`)!;
const panel = (name: string) => input(name).closest<HTMLElement>('[role="tabpanel"]')!;
const button = (name: string) => screen.getByRole('button', { name });
const press = (element: Element, key: string, more: object = {}) => act(async () => { fireEvent.keyDown(element, { key, ...more }); });
const click = (element: Element) => act(async () => { fireEvent.click(element); });
const resizeTo = (width: number) => act(async () => { mocks.width = width; mocks.resized.forEach((notify) => notify()); });
const menu = async (name: string, item: string) => {
  await press(tab(name), 'F10', { shiftKey: true });
  await click(screen.getByRole('menuitem', { name: item }));
};

/** A drag from a tab, let go at a fraction of the content's width below the rows, or over a row. */
function drag(name: string, target: Element, x: number, y: number) {
  const dataTransfer = { setData: vi.fn(), types: ['application/x-azito-tab'] };
  fireEvent.dragStart(tab(name), { dataTransfer });
  const drop = createEvent.drop(target, { dataTransfer });
  Object.defineProperties(drop, { clientX: { value: x * mocks.width }, clientY: { value: y } });
  fireEvent(target, drop);
}

beforeEach(async () => {
  localStorage.clear();
  mocks.width = 1000;
  mocks.resized.clear();
  mocks.setActiveTabId.mockClear();
  Element.prototype.scrollIntoView = () => {};
  vi.stubGlobal('CSS', { escape: (value: string) => value });
  vi.stubGlobal('ResizeObserver', class {
    constructor(private readonly notify: () => void) {}
    observe() { mocks.resized.add(this.notify); }
    unobserve() {}
    disconnect() { mocks.resized.delete(this.notify); }
  });
  vi.spyOn(Element.prototype, 'getBoundingClientRect').mockImplementation(function (this: Element) {
    const isRow = this.firstElementChild?.classList.contains('next-tabbar');
    const height = isRow ? 40 : 600;
    return { x: 0, y: 0, left: 0, top: 0, width: mocks.width, height, right: mocks.width, bottom: height } as DOMRect;
  });
  await i18n.changeLanguage('en');
});

describe('two panes of tabs', () => {
  it('keeps the content as it is through splitting, moving, merging, narrowing and widening', async () => {
    mount('a.md', 'b.md');
    const field = input('a.md');
    fireEvent.change(field, { target: { value: 'half' } });
    const same = () => { expect(input('a.md')).toBe(field); expect(field).toHaveValue('half'); };

    await click(button('Split right'));
    expect(rows()).toEqual([['b.md'], ['a.md']]);
    expect(tab('a.md')).toHaveFocus();
    same();
    expect(panel('a.md').style.visibility).toBe('visible');

    await menu('a.md', 'Move left');
    expect(rows()).toEqual([['b.md', 'a.md']]);
    same();

    await menu('a.md', 'Split right');
    await click(button('Stop splitting'));
    expect(rows()).toEqual([['b.md', 'a.md']]);
    same();

    await click(button('Split right'));
    await resizeTo(400);
    expect(rows()).toEqual([['b.md', 'a.md']]);
    expect(button('Stop splitting')).toBeDisabled();
    same();
    await resizeTo(0);
    expect(rows()).toEqual([['b.md', 'a.md']]);
    await resizeTo(1000);
    expect(rows()).toEqual([['b.md'], ['a.md']]);
    same();
  });

  it('shows the selected tab of each, and counts the one of the pane last touched as watched', async () => {
    mount('a.md', 'b.md');
    await click(button('Split right'));
    expect([panel('a.md').style.visibility, panel('b.md').style.visibility]).toEqual(['visible', 'visible']);
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(id('a.md'));
    fireEvent.pointerDown(input('b.md'));
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(id('b.md'));
    // Content taking the focus as it loads is not a touch; moving there from elsewhere is.
    fireEvent.focus(input('a.md'));
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(id('b.md'));
    fireEvent.focus(input('a.md'), { relatedTarget: input('b.md') });
    expect(mocks.setActiveTabId).toHaveBeenLastCalledWith(id('a.md'));
  });

  it('keeps the other pane usable when the content of one fails', async () => {
    vi.spyOn(console, 'error').mockImplementation(() => {});
    mount('a.md', 'b.md');
    await click(button('Split right'));
    await act(async () => { fireEvent.change(input('a.md'), { target: { value: 'crash' } }); });
    expect(screen.getByRole('alert')).toHaveTextContent('This tab cannot be shown');
    fireEvent.change(input('b.md'), { target: { value: 'still here' } });
    expect(input('b.md')).toHaveValue('still here');
  });

  it('closes the tab asked about, wherever it has moved meanwhile', async () => {
    mount('a.md', 'b.md', 'c.md');
    fireEvent.change(input('a.md'), { target: { value: 'half' } });
    await click(button('Close a.md'));
    act(() => tabs.moveTo(id('a.md'), 'right'));
    await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard and close' }));
    expect(rows()).toEqual([['b.md', 'c.md']]);
  });
});

describe('the menu of a tab closes tabs', () => {
  it('closes the one it was opened on', async () => {
    mount('a.md', 'b.md');
    await menu('b.md', 'Close');
    expect(rows()).toEqual([['a.md']]);
  });

  it('closes the others of its row alone, and selects it', async () => {
    mount('a.md', 'b.md', 'c.md', 'd.md');
    await click(button('Split right'));
    await menu('c.md', 'Close other tabs');
    // 'a.md' went to the pane of its own before: it stays.
    expect(rows()).toEqual([['c.md'], ['a.md']]);
    expect(tab('c.md')).toHaveAttribute('aria-selected', 'true');
    expect(tab('c.md')).toHaveFocus();
  });

  it('asks once for all that is unsaved, and closes nothing when refused', async () => {
    mount('a.md', 'b.md', 'c.md');
    fireEvent.change(input('a.md'), { target: { value: 'half' } });
    await click(tab('b.md'));
    fireEvent.change(input('b.md'), { target: { value: 'half' } });
    await menu('c.md', 'Close other tabs');
    const question = screen.getByRole('alertdialog');
    expect(question).toHaveTextContent('a.md');
    expect(question).toHaveTextContent('b.md');
    await click(within(question).getByRole('button', { name: 'Cancel' }));
    expect(rows()).toEqual([['a.md', 'b.md', 'c.md']]);

    await menu('c.md', 'Close other tabs');
    await click(within(screen.getByRole('alertdialog')).getByRole('button', { name: 'Discard and close' }));
    expect(rows()).toEqual([['c.md']]);
  });
});

describe('what follows the tabs', () => {
  it('takes a press meant for it although a tab came before the click, and the tab does not', async () => {
    const added = vi.fn();
    function WithAdd() {
      tabs = useNextTabs(false);
      return <TabPanes tabs={tabs} afterTabs={() => <button type="button" onClick={added}>add</button>} />;
    }
    localStorage.setItem(TABS_KEY, JSON.stringify({ v: 1, tabs: [entry('a.md')], activeId: id('a.md') }));
    render(<HotkeyProvider><ConfirmProvider><WithAdd /></ConfirmProvider></HotkeyProvider>);

    const at = { bubbles: true, clientX: 300, clientY: 10 };
    fireEvent(button('add'), new MouseEvent('pointerdown', at));
    act(() => tabs.open('storage-file', { projectId: 1, filename: 'b.md', originalName: 'b.md' }, 'b.md'));
    act(() => tabs.select(id('a.md')));
    // The new tab has come under the pointer.
    await act(async () => { fireEvent(tab('b.md'), new MouseEvent('click', at)); });

    expect(added).toHaveBeenCalledTimes(1);
    expect(tab('b.md')).toHaveAttribute('aria-selected', 'false');
  });
});

describe('dragging between panes', () => {
  const body = (name: string) => tab(name).closest('.next-tabbar')!.parentElement!.parentElement!;

  it('splits from an edge, then moves onto the content and onto a row', () => {
    mount('a.md', 'b.md', 'c.md');
    drag('c.md', body('a.md'), 0.02, 300);
    expect(rows()).toEqual([['c.md'], ['a.md', 'b.md']]);
    drag('a.md', body('c.md'), 0.02, 300);
    expect(rows()).toEqual([['c.md', 'a.md'], ['b.md']]);
    drag('b.md', tab('c.md'), 0.9, 10);
    expect(rows()).toEqual([['c.md', 'a.md', 'b.md']]);
  });

  it('gives the content back after a drag that is given up, and leaves files to it', () => {
    mount('a.md', 'b.md');
    const dataTransfer = { setData: vi.fn(), types: ['application/x-azito-tab'] };
    fireEvent.dragStart(tab('b.md'), { dataTransfer });
    expect(panel('a.md').style.pointerEvents).toBe('none');
    fireEvent.keyDown(window, { key: 'Escape' });
    expect(panel('a.md').style.pointerEvents).toBe('auto');
    fireEvent.dragStart(tab('b.md'), { dataTransfer });
    fireEvent.dragEnd(tab('b.md'), { dataTransfer });
    expect(panel('a.md').style.pointerEvents).toBe('auto');
    fireEvent.drop(input('a.md'), { dataTransfer: { types: ['Files'] } });
    expect(rows()).toEqual([['a.md', 'b.md']]);
  });
});

describe('the keyboard alone', () => {
  it('splits, goes into a pane, moves the divider, moves a tab and stops splitting', async () => {
    mount('a.md', 'b.md');
    await click(button('Split right'));
    expect(screen.getAllByRole('tablist').map((list) => list.getAttribute('aria-label'))).toEqual(['Left tabs', 'Right tabs']);

    await press(tab('b.md'), 'ArrowDown');
    expect(panel('b.md')).toHaveFocus();
    await press(tab('a.md'), 'ArrowDown');
    expect(panel('a.md')).toHaveFocus();

    const divider = screen.getByRole('separator', { name: 'Pane divider' });
    expect(divider).toHaveAttribute('aria-valuenow', '50');
    await press(divider, 'ArrowLeft');
    expect(divider).toHaveAttribute('aria-valuenow', '48');
    // Neither side goes under 300px.
    for (let i = 0; i < 40; i++) await press(divider, 'ArrowLeft');
    expect(divider).toHaveAttribute('aria-valuenow', '30');

    await menu('b.md', 'Move right');
    expect(rows()).toEqual([['a.md', 'b.md']]);
    expect(tab('b.md')).toHaveFocus();
    expect(screen.getByRole('button', { name: 'Split right' })).toBeEnabled();
  });

  const offered = () => screen.getAllByRole('menuitem').map((item) => [item.textContent, !(item as HTMLButtonElement).disabled]);

  it('offers what cannot be done as disabled with one tab', async () => {
    mount('a.md');
    expect(button('Split right')).toBeDisabled();
    await press(tab('a.md'), 'F10', { shiftKey: true });
    expect(offered()).toEqual([['Close', true], ['Close other tabs', false], ['Split right', false]]);
  });

  it('opens the menu of a tab on a long press, which moves it', async () => {
    mount('a.md', 'b.md');
    vi.useFakeTimers();
    fireEvent.touchStart(tab('b.md'), { touches: [{ clientX: 5, clientY: 5 }] });
    await act(async () => { vi.advanceTimersByTime(500); });
    vi.useRealTimers();
    await click(screen.getByRole('menuitem', { name: 'Split right' }));
    expect(rows()).toEqual([['a.md'], ['b.md']]);
  });

  it('offers no split on a narrow screen, in the row or in the menu of a right click', async () => {
    mount('a.md', 'b.md');
    await resizeTo(400);
    expect(button('Split right')).toBeDisabled();
    await act(async () => { fireEvent.contextMenu(tab('b.md')); });
    expect(offered()).toEqual([['Close', true], ['Close other tabs', true], ['Split right', false]]);
  });
});
