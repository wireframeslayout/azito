import { act, cleanup, fireEvent, render as renderBare, screen, waitFor, within } from '@testing-library/react';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import StoragePanel from '../StoragePanel';
import { HotkeyProvider, useHotkey } from '../../hooks/useHotkeys';
import { STORAGE_DRAG_TYPE } from '../../lib/fileDrag';
import ja from '../../i18n/locales/ja/storage.json';

const listPage = vi.fn();
const deleteMany = vi.fn();
const moveMany = vi.fn();
const stat = vi.fn();
const rename = vi.fn();
const create = vi.fn();
const ensureFolder = vi.fn();
const confirm = vi.fn();
const { uploadFile, showToast } = vi.hoisted(() => ({ uploadFile: vi.fn(), showToast: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => ({ ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string, options?: Record<string, unknown>) => key === 'list.errors.partial_failure' ? ja.list.errors.partial_failure : options?.name ? `${key} ${options.name}` : options?.count !== undefined ? `${key} ${options.count}` : key, i18n: { language: 'ja' } }) }));
vi.mock('../../api/client', () => ({ uploadFile, fetchBlob: vi.fn() }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('./StorageStatusGate', () => ({ StorageStatusGate: ({ children }: { children: React.ReactNode }) => children }));
vi.mock('../files/backend/StorageFilesBackend', () => ({ StorageApiError: class extends Error { constructor(message: string, public status: number, public code?: string) { super(message); } }, StorageFilesBackend: class {
  source = 'storage:1'; listPage = listPage; deleteMany = deleteMany; moveMany = moveMany; stat = stat; rename = rename; create = create; ensureFolder = ensureFolder;
} }));


const originalMatchMedia = window.matchMedia;
function useScreen(mobile: boolean, hovers = !mobile) {
  window.matchMedia = vi.fn().mockImplementation((query: string) => ({ matches: query.includes('max-width') ? mobile : !hovers, addEventListener: vi.fn(), removeEventListener: vi.fn() }));
}
function render(props: Partial<Parameters<typeof StoragePanel>[0]> = {}) {
  return renderBare(<HotkeyProvider><StoragePanel projectId={1} {...props} /></HotkeyProvider>);
}
const row = (name: string) => screen.getByRole('row', { name: new RegExp(`^${name},`) });
const findRow = (name: string) => screen.findByRole('row', { name: new RegExp(`^${name},`) });
const focusRow = async (name: string) => { const target = await findRow(name); act(() => target.focus()); };
const rowNames = () => screen.getAllByRole('row').map((item) => item.getAttribute('aria-label')?.split(',')[0]);
const menuNames = () => screen.getAllByRole('menuitem').map((item) => item.querySelector('.menu-item-label')?.textContent);
const press = (key: string, options: object = {}) => fireEvent.keyDown(document.activeElement!, { key, ...options });
const isSelected = (name: string) => row(name).getAttribute('aria-selected') === 'true';
const FOLDER = { name: 'folder', path: 'folder/', type: 'directory' };
const FILE = { name: 'a.txt', path: 'a.txt', type: 'file', size: 4, lastModified: '2024-01-01' };
const OTHER = { name: 'b.txt', path: 'b.txt', type: 'file', size: 8, lastModified: '2024-01-02' };

describe('StoragePanel', () => {
  beforeEach(() => {
    vi.clearAllMocks();
    useScreen(false);
    listPage.mockReset().mockResolvedValue({ entries: [FOLDER, FILE, OTHER], nextCursor: null });
    confirm.mockResolvedValue(true);
    stat.mockReset().mockResolvedValue({ count: 2, totalSize: 12, truncated: false });
    for (const change of [deleteMany, moveMany, rename, ensureFolder]) change.mockReset().mockResolvedValue(undefined);
    create.mockReset().mockImplementation(async (path: string) => path);
    uploadFile.mockReset().mockResolvedValue({});
  });
  // Unmount first: a late render still asks for it.
  afterEach(() => { cleanup(); window.matchMedia = originalMatchMedia; });

  describe('browsing', () => {
    it('navigates a folder and back to the root', async () => {
      render();
      fireEvent.click(await findRow('folder'));
      await waitFor(() => expect(listPage).toHaveBeenCalledWith('folder/', null));
      fireEvent.click(screen.getByRole('button', { name: 'list.root' }));
      await waitFor(() => expect(listPage).toHaveBeenLastCalledWith('', null));
    });
    it('opens a file on a click and marks the one whose tab is shown', async () => {
      const preview = vi.fn();
      render({ onFilePreview: preview, activeTabId: 'storage-file:1:b.txt' });
      fireEvent.click(await findRow('a.txt'));
      expect(preview).toHaveBeenCalledWith(expect.objectContaining({ key: 'projects/1/a.txt', originalName: 'a.txt' }));
      expect(row('b.txt')).toHaveAttribute('aria-current', 'true');
      expect(isSelected('b.txt')).toBe(false);
    });
    it('sorts by the menu in both directions with missing values last', async () => {
      listPage.mockResolvedValue({ entries: [
        { name: 'small', path: 'small', type: 'file', size: 1, lastModified: '2020-01-01' },
        { name: 'large', path: 'large', type: 'file', size: 10, lastModified: '2025-01-01' },
        { name: 'unknown', path: 'unknown', type: 'file' },
      ], nextCursor: null });
      render();
      await findRow('small');
      const choose = (name: string) => { fireEvent.click(screen.getByRole('button', { name: 'sort.label' })); fireEvent.click(screen.getByRole('menuitemradio', { name })); };
      choose('sort.size'); expect(rowNames()).toEqual(['small', 'large', 'unknown']);
      choose('sort.desc'); expect(rowNames()).toEqual(['large', 'small', 'unknown']);
      choose('sort.date'); expect(rowNames()).toEqual(['large', 'small', 'unknown']);
      choose('sort.asc'); expect(rowNames()).toEqual(['small', 'large', 'unknown']);
      fireEvent.click(screen.getByRole('button', { name: 'sort.label' }));
      expect(screen.getByRole('menuitemradio', { name: 'sort.date' })).toBeChecked();
      expect(screen.getByRole('menuitemradio', { name: 'sort.name' })).not.toBeChecked();
    });
    it('says when the filter finds nothing, and clears it', async () => {
      render();
      await findRow('a.txt');
      fireEvent.change(screen.getByRole('textbox', { name: 'list.filter' }), { target: { value: 'zzz' } });
      expect(screen.getByRole('heading', { name: 'list.noMatch' })).toBeInTheDocument();
      fireEvent.click(screen.getAllByRole('button', { name: 'actions.clearFilter' })[1]);
      expect(row('a.txt')).toBeInTheDocument();
    });
    it('shows how much is stored after the list, again after a change, and says when it cannot', async () => {
      stat.mockResolvedValueOnce({ count: 10000, totalSize: 2 * 1024 ** 3, truncated: true }).mockRejectedValueOnce(new Error('down'));
      render();
      expect(await screen.findByText('usage.atLeast')).toBeInTheDocument();
      expect(stat).toHaveBeenCalledWith('');
      fireEvent.click(screen.getByRole('button', { name: 'menu.refresh' }));
      expect(await screen.findByRole('img', { name: 'usage.error' })).toBeInTheDocument();
    });
    it('measures once, not for every folder, and again after a change', async () => {
      const measured = () => stat.mock.calls.filter(([path]) => path === '').length;
      render();
      for (let round = 0; round < 2; round++) {
        fireEvent.click(await findRow('folder'));
        fireEvent.click(screen.getByRole('button', { name: 'list.root' }));
      }
      await findRow('folder');
      expect(measured()).toBe(1);
      await focusRow('a.txt'); press('Delete');
      await waitFor(() => expect(measured()).toBe(2));
    });
    it('drops an answer about the usage that a newer one overtook', async () => {
      let finishOld!: (value: object) => void;
      stat.mockReturnValueOnce(new Promise((resolve) => { finishOld = resolve; })).mockResolvedValueOnce({ count: 1, totalSize: 2048, truncated: false });
      render(); await findRow('a.txt');
      fireEvent.click(screen.getByRole('button', { name: 'menu.refresh' }));
      expect(await screen.findByText('2 KB')).toBeInTheDocument();
      await act(async () => finishOld({ count: 1, totalSize: 9 * 1024, truncated: false }));
      expect(screen.getByText('2 KB')).toBeInTheDocument();
    });
    it('retries the failed next page even when the first page is empty', async () => {
      listPage.mockReset().mockResolvedValueOnce({ entries: [], nextCursor: 'next' }).mockRejectedValueOnce(new Error('page failed')).mockResolvedValueOnce({ entries: [], nextCursor: null });
      render();
      fireEvent.click(await screen.findByRole('button', { name: 'list.loadMore' }));
      fireEvent.click(await screen.findByRole('button', { name: 'list.reload' }));
      await waitFor(() => expect(listPage).toHaveBeenCalledTimes(3));
      expect(listPage.mock.calls[2]).toEqual(['', 'next']);
    });
  });

  describe('menus', () => {
    it('selects only the row that is right-clicked and offers what fits a file', async () => {
      render();
      fireEvent.click(within(await findRow('b.txt')).getByRole('checkbox'));
      fireEvent.contextMenu(row('a.txt'));
      expect([isSelected('a.txt'), isSelected('b.txt')]).toEqual([true, false]);
      expect(menuNames()).toEqual(['menu.open', 'menu.download', 'menu.copyUrl', 'menu.rename', 'menu.move', 'menu.info', 'menu.delete']);
      expect(screen.getByRole('menu', { name: 'a.txt' })).toHaveTextContent('a.txt · 4 B');
    });
    it('offers an upload into a folder', async () => {
      const { container } = render();
      fireEvent.contextMenu(await findRow('folder'));
      expect(menuNames()).toEqual(['menu.open', 'menu.uploadHere', 'menu.rename', 'menu.move', 'menu.info', 'menu.delete']);
      fireEvent.click(screen.getByRole('menuitem', { name: 'menu.uploadHere' }));
      fireEvent.change(container.querySelector('[data-upload="files"]')!, { target: { files: [new File(['x'], 'x.txt')] } });
      await waitFor(() => expect(uploadFile).toHaveBeenCalledWith('/projects/1/storage/upload?prefix=folder%2F', expect.any(File)));
    });
    it('is about the whole selection on a selected row', async () => {
      render();
      fireEvent.click(await findRow('a.txt'), { ctrlKey: true });
      fireEvent.click(row('b.txt'), { ctrlKey: true });
      fireEvent.contextMenu(row('b.txt'));
      expect(menuNames()).toEqual(['menu.move', 'menu.delete', 'menu.clearSelection']);
      expect(screen.getByRole('menu')).toHaveTextContent('selection.items 2 · 12 B');
      fireEvent.click(screen.getByRole('menuitem', { name: 'menu.clearSelection' }));
      expect(isSelected('a.txt')).toBe(false);
    });
    it('offers the folder actions beside the rows', async () => {
      const { container } = render();
      await findRow('a.txt');
      fireEvent.contextMenu(container.querySelector('.storage-list')!);
      expect(menuNames()).toEqual(['menu.newFolder', 'menu.newFile', 'menu.uploadFiles', 'menu.uploadFolder', 'menu.selectAll', 'menu.refresh']);
      fireEvent.click(screen.getByRole('menuitem', { name: 'menu.selectAll' }));
      expect(['folder', 'a.txt', 'b.txt'].every(isSelected)).toBe(true);
    });
    it('leaves the focus in the name field when "rename" is chosen', async () => {
      render();
      await focusRow('a.txt');
      fireEvent.contextMenu(row('a.txt'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'menu.rename' }));
      expect(screen.getByRole('textbox', { name: 'menu.rename' })).toHaveFocus();
    });
    it('opens the same menu from the row button, and closes it on a second press', async () => {
      render();
      const more = within(await findRow('a.txt')).getByRole('button', { name: 'menu.for a.txt' });
      const click = () => { fireEvent.mouseDown(more); fireEvent.click(more); };
      click(); expect(menuNames()).toContain('menu.copyUrl');
      click(); expect(screen.queryByRole('menu')).toBeNull();
    });
  });

  describe('keyboard', () => {
    it('is one tab stop and moves with the arrows, Home and End', async () => {
      render();
      await focusRow('folder');
      expect(screen.getAllByRole('row').filter((item) => item.tabIndex === 0)).toEqual([row('folder')]);
      press('ArrowDown'); expect(row('a.txt')).toHaveFocus(); expect(row('a.txt').tabIndex).toBe(0);
      press('End'); expect(row('b.txt')).toHaveFocus();
      press('ArrowDown'); expect(row('b.txt')).toHaveFocus();
      press('Home'); expect(row('folder')).toHaveFocus();
      expect(isSelected('folder')).toBe(false);
    });
    it('selects with Space, a range with Shift, everything with Ctrl+A, and clears with Escape', async () => {
      render();
      await focusRow('a.txt');
      press(' '); expect(isSelected('a.txt')).toBe(true);
      press('ArrowDown', { shiftKey: true }); expect([isSelected('a.txt'), isSelected('b.txt'), isSelected('folder')]).toEqual([true, true, false]);
      press('a', { ctrlKey: true }); expect(isSelected('folder')).toBe(true);
      press('Escape'); expect(['folder', 'a.txt', 'b.txt'].some(isSelected)).toBe(false);
    });
    it('enters a folder with Enter, focuses its first row, and comes back to the folder with Backspace', async () => {
      render();
      await focusRow('folder');
      listPage.mockResolvedValueOnce({ entries: [{ ...OTHER, name: 'inner.txt', path: 'folder/inner.txt' }], nextCursor: null });
      press('Enter');
      await waitFor(() => expect(row('inner.txt')).toHaveFocus());
      press('Backspace');
      await waitFor(() => expect(row('folder')).toHaveFocus());
    });
    it('renames with F2 and keeps the focus on the row', async () => {
      render();
      await focusRow('a.txt');
      press('F2');
      const field = screen.getByRole('textbox', { name: 'menu.rename' });
      expect(field).toHaveFocus();
      expect([(field as HTMLInputElement).selectionStart, (field as HTMLInputElement).selectionEnd]).toEqual([0, 1]);
      press('Escape'); expect(row('a.txt')).toHaveFocus();
      press('F2'); fireEvent.change(screen.getByRole('textbox', { name: 'menu.rename' }), { target: { value: 'c.txt' } });
      press('Enter');
      await waitFor(() => expect(rename).toHaveBeenCalledWith('a.txt', 'c.txt'));
      await waitFor(() => expect(row('a.txt')).toHaveFocus());
    });
    it('does not end a name while the input method is converting', async () => {
      render();
      await focusRow('a.txt'); press('F2');
      fireEvent.keyDown(document.activeElement!, { key: 'Enter', isComposing: true });
      expect(screen.getByRole('textbox', { name: 'menu.rename' })).toBeInTheDocument();
      expect(rename).not.toHaveBeenCalled();
    });
    it('deletes with Delete after a confirmation and moves the focus to the next row', async () => {
      render();
      await focusRow('a.txt');
      listPage.mockResolvedValueOnce({ entries: [FOLDER, OTHER], nextCursor: null });
      press('Delete');
      await waitFor(() => expect(deleteMany).toHaveBeenCalledWith([expect.objectContaining({ path: 'a.txt' })]));
      await waitFor(() => expect(row('b.txt')).toHaveFocus());
    });
    it('never deletes or renames a row that does not have the focus', async () => {
      const { container } = render();
      await focusRow('a.txt');
      act(() => container.querySelector<HTMLElement>('.storage-list')!.focus());
      press('Delete'); press('F2');
      expect(confirm).not.toHaveBeenCalled();
      expect(screen.queryByRole('textbox', { name: 'menu.rename' })).toBeNull();
    });
    it('takes Delete beside the rows for the selection', async () => {
      const { container } = render();
      fireEvent.click(await findRow('b.txt'), { ctrlKey: true });
      act(() => container.querySelector<HTMLElement>('.storage-list')!.focus());
      press('Delete');
      await waitFor(() => expect(deleteMany).toHaveBeenCalledWith([expect.objectContaining({ path: 'b.txt' })]));
    });
    it('clears with Escape a selection the filter hides', async () => {
      render();
      fireEvent.click(await findRow('a.txt'), { ctrlKey: true });
      const filter = screen.getByRole('textbox', { name: 'list.filter' });
      fireEvent.change(filter, { target: { value: 'b.txt' } });
      await focusRow('b.txt'); press('Escape');
      fireEvent.change(filter, { target: { value: '' } });
      expect(isSelected('a.txt')).toBe(false);
    });
    it('selects with Space twice without opening the search', async () => {
      localStorage.setItem('azito-hotkeys', JSON.stringify({ 'search.open': { text: 'Space Space' } }));
      const search = vi.fn();
      function Search() { useHotkey({ action: 'search.open', scope: 'global', when: 'not-editable', handler: search }); return null; }
      renderBare(<HotkeyProvider><Search /><StoragePanel projectId={1} /></HotkeyProvider>);
      await focusRow('a.txt');
      press(' '); expect(isSelected('a.txt')).toBe(true);
      press(' '); expect(isSelected('a.txt')).toBe(false);
      expect(search).not.toHaveBeenCalled();
      act(() => (document.activeElement as HTMLElement).blur());
      fireEvent.keyDown(document.body, { key: ' ' }); fireEvent.keyDown(document.body, { key: ' ' });
      expect(search).toHaveBeenCalledOnce();
    });
    it('leaves the focus on the control that ended a rename', async () => {
      render(); await focusRow('a.txt'); press('F2');
      act(() => screen.getByRole('textbox', { name: 'menu.rename' }).blur());
      await waitFor(() => expect(screen.queryByRole('textbox', { name: 'menu.rename' })).toBeNull());
      expect(row('a.txt')).not.toHaveFocus();
    });
    it.each([['ContextMenu', {}], ['F10', { shiftKey: true }]])('opens the menu with %s and returns to the row', async (key, options) => {
      render();
      await focusRow('a.txt');
      press(key, options);
      expect(screen.getByRole('menuitem', { name: 'menu.open' })).toHaveFocus();
      press('Escape'); expect(row('a.txt')).toHaveFocus();
      expect(isSelected('a.txt')).toBe(true);
    });
  });

  describe('selection', () => {
    it('shows the bar only from the second entry, and a download only when all are files', async () => {
      render();
      fireEvent.click(await findRow('a.txt'), { ctrlKey: true });
      expect(screen.queryByRole('group', { name: 'selection.label' })).toBeNull();
      fireEvent.click(row('b.txt'), { ctrlKey: true });
      const bar = () => within(screen.getByRole('group', { name: 'selection.label' }));
      expect(bar().getByText('selection.count 2')).toBeInTheDocument();
      expect(bar().getByRole('button', { name: 'menu.download' })).toBeInTheDocument();
      fireEvent.click(row('folder'), { ctrlKey: true });
      expect(bar().queryByRole('button', { name: 'menu.download' })).toBeNull();
      fireEvent.click(bar().getByRole('button', { name: 'menu.clearSelection' }));
      expect(screen.queryByRole('group', { name: 'selection.label' })).toBeNull();
    });
    it('takes a range with Shift, also on a checkbox', async () => {
      render();
      fireEvent.click(await findRow('folder'), { ctrlKey: true });
      fireEvent.click(row('b.txt'), { shiftKey: true });
      expect(['folder', 'a.txt', 'b.txt'].every(isSelected)).toBe(true);
      press('Escape');
      fireEvent.click(within(row('a.txt')).getByRole('checkbox'));
      fireEvent.click(within(row('b.txt')).getByRole('checkbox'), { shiftKey: true });
      expect([isSelected('folder'), isSelected('a.txt'), isSelected('b.txt')]).toEqual([false, true, true]);
    });
    it('does not act on selected items hidden by the filter', async () => {
      render();
      await findRow('a.txt');
      for (const name of ['folder', 'a.txt', 'b.txt']) fireEvent.click(row(name), { ctrlKey: true });
      fireEvent.change(screen.getByRole('textbox', { name: 'list.filter' }), { target: { value: '.txt' } });
      fireEvent.click(screen.getByRole('button', { name: 'menu.delete' }));
      await waitFor(() => expect(deleteMany).toHaveBeenCalledWith([expect.objectContaining({ path: 'a.txt' }), expect.objectContaining({ path: 'b.txt' })]));
      expect(stat).not.toHaveBeenCalledWith('folder/');
    });
  });

  describe('deleting', () => {
    const removeFolder = async () => { await focusRow('folder'); press('Delete'); };
    it('checks folder statistics before confirming', async () => {
      render(); await removeFolder();
      await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ danger: true, message: 'list.deleteMessage folder'.replace(' folder', ' 2') })));
      expect(stat).toHaveBeenCalledWith('folder/');
      await waitFor(() => expect(deleteMany).toHaveBeenCalled());
    });
    it('says "at least" when the server stopped counting', async () => {
      stat.mockResolvedValue({ count: 10000, totalSize: 12, truncated: true });
      render(); await removeFolder();
      await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'list.deleteMessageAtLeast 10000' })));
    });
    it('confirms files without folder statistics, and leaves them when declined', async () => {
      confirm.mockResolvedValue(false);
      render(); await focusRow('a.txt'); press('Delete');
      await waitFor(() => expect(confirm).toHaveBeenCalledWith(expect.objectContaining({ message: 'list.deleteMessageFiles' })));
      expect(stat).not.toHaveBeenCalledWith(expect.stringMatching(/./));
      expect(deleteMany).not.toHaveBeenCalled();
    });
    it('does not delete when folder statistics fail', async () => {
      stat.mockRejectedValue(new Error('stat failed'));
      render(); await removeFolder();
      await waitFor(() => expect(showToast).toHaveBeenCalledWith('stat failed'));
      expect(confirm).not.toHaveBeenCalled();
      expect(deleteMany).not.toHaveBeenCalled();
    });
    it('explains a partial failure and forgets selected entries that are gone', async () => {
      const { StorageApiError } = await import('../files/backend/StorageFilesBackend');
      deleteMany.mockRejectedValueOnce(new StorageApiError('raw server error', 502, 'partial_failure'));
      render();
      for (const name of ['folder', 'a.txt', 'b.txt']) fireEvent.click(await findRow(name), { ctrlKey: true });
      listPage.mockResolvedValue({ entries: [FILE, OTHER], nextCursor: null });
      fireEvent.click(screen.getByRole('button', { name: 'menu.delete' }));
      await waitFor(() => expect(showToast).toHaveBeenCalledWith(ja.list.errors.partial_failure));
      await waitFor(() => expect(within(screen.getByRole('group', { name: 'selection.label' })).getByText('selection.count 2')).toBeInTheDocument());
    });
  });

  describe('creating', () => {
    it('makes a folder and focuses it', async () => {
      render(); await findRow('a.txt');
      fireEvent.click(screen.getByRole('button', { name: 'menu.newFolder' }));
      fireEvent.change(screen.getByRole('textbox', { name: 'explorer.newFolder' }), { target: { value: 'new' } });
      listPage.mockResolvedValue({ entries: [FOLDER, { name: 'new', path: 'new/', type: 'directory' }, FILE], nextCursor: null });
      press('Enter');
      await waitFor(() => expect(create).toHaveBeenCalledWith('new/', 'directory'));
      await waitFor(() => expect(row('new')).toHaveFocus());
    });
    it('makes an empty file under a free name and opens it', async () => {
      listPage.mockResolvedValue({ entries: [{ ...FILE, name: 'list.untitled.md' }], nextCursor: null });
      create.mockResolvedValue('123_list.untitled 2.md');
      const preview = vi.fn();
      render({ onFilePreview: preview }); await screen.findByRole('grid');
      fireEvent.click(screen.getByRole('button', { name: 'menu.newFile' }));
      expect(screen.getByRole('textbox', { name: 'explorer.newFile' })).toHaveValue('list.untitled 2.md');
      press('Enter');
      await waitFor(() => expect(create).toHaveBeenCalledWith('list.untitled 2.md', 'file'));
      await waitFor(() => expect(preview).toHaveBeenCalledWith(expect.objectContaining({ key: 'projects/1/123_list.untitled 2.md', originalName: 'list.untitled 2.md' })));
    });
  });

  describe('info and move', () => {
    it('counts a folder in the info dialog, with loading, an error and a retry', async () => {
      render(); fireEvent.contextMenu(await findRow('folder'));
      let fail!: (error: Error) => void;
      stat.mockReturnValueOnce(new Promise((_, reject) => { fail = reject; }));
      fireEvent.click(screen.getByRole('menuitem', { name: 'menu.info' }));
      const dialog = within(screen.getByRole('dialog', { name: 'info.title' }));
      expect(dialog.getByRole('status')).toHaveTextContent('info.counting');
      await act(async () => fail(new Error('x')));
      expect(dialog.getByRole('alert')).toHaveTextContent('info.countError');
      fireEvent.click(dialog.getByRole('button', { name: 'retry' }));
      await waitFor(() => expect(dialog.getByRole('status')).toHaveTextContent('info.contentsValue 2'));
    });
    it('explains in the dialog why a folder could not be made', async () => {
      const { StorageApiError } = await import('../files/backend/StorageFilesBackend');
      create.mockRejectedValue(new StorageApiError('Folder already exists', 409, 'exists'));
      render(); fireEvent.contextMenu(await findRow('a.txt'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'menu.move' }));
      const dialog = within(screen.getByRole('dialog', { name: 'move.titleOne a.txt' }));
      await dialog.findByRole('button', { name: 'folder' });
      fireEvent.click(dialog.getByRole('button', { name: 'menu.newFolder' }));
      fireEvent.change(dialog.getByRole('textbox'), { target: { value: 'new' } });
      fireEvent.keyDown(dialog.getByRole('textbox'), { key: 'Enter' });
      expect(await dialog.findByRole('alert')).toHaveTextContent('list.errors.exists');
    });
    it('moves the selection to the folder chosen in the dialog and focuses what stays', async () => {
      render();
      await focusRow('a.txt');
      fireEvent.contextMenu(row('a.txt'));
      fireEvent.click(screen.getByRole('menuitem', { name: 'menu.move' }));
      const dialog = within(screen.getByRole('dialog', { name: 'move.titleOne a.txt' }));
      fireEvent.click(await dialog.findByRole('button', { name: 'folder' }));
      await waitFor(() => expect(dialog.getByRole('button', { name: 'list.moveHere' })).toBeEnabled());
      listPage.mockResolvedValue({ entries: [FOLDER, OTHER], nextCursor: null });
      fireEvent.click(dialog.getByRole('button', { name: 'list.moveHere' }));
      await waitFor(() => expect(moveMany).toHaveBeenCalledWith([expect.objectContaining({ path: 'a.txt' })], 'folder/'));
      await waitFor(() => expect(row('b.txt')).toHaveFocus());
    });
  });

  describe('dragging', () => {
    const transferOf = (types: string[]) => ({ types, items: [], files: [], setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '', dropEffect: '' });
    it('moves the selection onto a folder', async () => {
      render();
      fireEvent.click(await findRow('a.txt'), { ctrlKey: true });
      fireEvent.click(row('b.txt'), { ctrlKey: true });
      const dataTransfer = transferOf([STORAGE_DRAG_TYPE]);
      fireEvent.dragStart(row('b.txt'), { dataTransfer });
      expect(dataTransfer.setData).toHaveBeenCalledWith(STORAGE_DRAG_TYPE, JSON.stringify(['a.txt', 'b.txt']));
      expect(fireEvent.dragOver(row('folder'), { dataTransfer })).toBe(false);
      expect(row('folder').className).toContain('is-drop-target');
      fireEvent.drop(row('folder'), { dataTransfer });
      await waitFor(() => expect(moveMany).toHaveBeenCalledWith([expect.objectContaining({ path: 'a.txt' }), expect.objectContaining({ path: 'b.txt' })], 'folder/'));
    });
    it('does not take a folder into itself, or entries to where they are', async () => {
      render();
      const dataTransfer = transferOf([STORAGE_DRAG_TYPE]);
      fireEvent.dragStart(await findRow('folder'), { dataTransfer });
      for (const target of [row('folder'), row('a.txt'), screen.getByRole('button', { name: 'list.root' })]) {
        expect(fireEvent.dragOver(target, { dataTransfer })).toBe(true);
        fireEvent.drop(target, { dataTransfer });
      }
      expect(moveMany).not.toHaveBeenCalled();
    });
    it('moves out of a folder through the breadcrumb', async () => {
      render();
      fireEvent.click(await findRow('folder'));
      listPage.mockResolvedValue({ entries: [], nextCursor: null });
      await waitFor(() => expect(listPage).toHaveBeenCalledWith('folder/', null));
      const dataTransfer = transferOf([STORAGE_DRAG_TYPE]);
      const inner = await screen.findByRole('row', { name: /^a\.txt,/ });
      inner.dataset.path = 'a.txt';
      fireEvent.dragStart(inner, { dataTransfer });
      // The mocked page keeps root paths, so the root is "the same place"; a folder's crumb is not.
      expect(fireEvent.dragOver(screen.getByRole('button', { name: 'folder' }), { dataTransfer })).toBe(false);
    });
    it('uploads files of the system into the folder they are dropped on', async () => {
      render();
      const file = new File(['x'], 'x.txt');
      const dataTransfer = { ...transferOf(['Files']), items: [{ kind: 'file', getAsFile: () => file }] };
      fireEvent.dragOver(await findRow('folder'), { dataTransfer });
      expect(screen.getByText('list.dropInto')).toBeInTheDocument();
      fireEvent.drop(row('folder'), { dataTransfer });
      await waitFor(() => expect(uploadFile).toHaveBeenCalledWith('/projects/1/storage/upload?prefix=folder%2F', file));
      expect(moveMany).not.toHaveBeenCalled();
    });
    it('does not consume tab drag events', async () => {
      const { container } = render();
      await findRow('folder');
      const dataTransfer = transferOf(['application/x-azito-tab']);
      expect(fireEvent.dragOver(container.querySelector('.storage-panel')!, { dataTransfer })).toBe(true);
      expect(fireEvent.dragOver(row('folder'), { dataTransfer })).toBe(true);
    });
  });

  describe('uploading', () => {
    const choose = (container: HTMLElement, files: File[]) => fireEvent.change(container.querySelector('[data-upload="files"]')!, { target: { files } });
    it('continues after failures, lists each, and sends them again', async () => {
      uploadFile.mockRejectedValueOnce(new Error('first')).mockRejectedValueOnce(new Error('second'));
      const { container } = render(); await findRow('folder');
      choose(container, [new File(['a'], 'x.txt'), new File(['b'], 'y.txt')]);
      const alert = within(await screen.findByRole('alert'));
      expect(alert.getByText('x.txt')).toHaveTextContent('first');
      expect(alert.getByText('y.txt')).toHaveTextContent('second');
      expect(uploadFile).toHaveBeenCalledTimes(2);
      await waitFor(() => expect(screen.getByRole('button', { name: 'menu.refresh' })).toBeEnabled());
      fireEvent.click(alert.getByRole('button', { name: 'list.retryOne x.txt' }));
      await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(3));
      await waitFor(() => expect(screen.queryByText('x.txt')).toBeNull());
      expect(screen.getByText('y.txt')).toBeInTheDocument();
    });
    it('stops after the file being sent', async () => {
      let finish!: (value: object) => void;
      uploadFile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const { container } = render(); await findRow('folder');
      choose(container, [new File(['a'], 'x.txt'), new File(['b'], 'y.txt')]);
      fireEvent.click(await screen.findByRole('button', { name: 'list.cancelUpload' }));
      expect(screen.getByRole('button', { name: 'list.cancelling' })).toBeDisabled();
      await act(async () => finish({}));
      await waitFor(() => expect(screen.queryByRole('progressbar')).toBeNull());
      expect(uploadFile).toHaveBeenCalledTimes(1);
      expect(screen.getByText('y.txt')).toHaveTextContent('list.unsent');
      expect(screen.queryByText('x.txt')).toBeNull();
    });
    it('keeps what a stopped retry did not send, and sends it to the folder first chosen', async () => {
      const files = ['x.txt', 'y.txt', 'z.txt'].map((name) => new File(['a'], name));
      uploadFile.mockRejectedValue(new Error('down'));
      const { container } = render(); await findRow('folder');
      choose(container, files);
      await waitFor(() => expect(screen.getByRole('button', { name: 'list.retryAll' })).toBeInTheDocument());
      fireEvent.click(row('folder'));
      await waitFor(() => expect(listPage).toHaveBeenCalledWith('folder/', null));
      let finish!: (value: object) => void;
      uploadFile.mockReset().mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; })).mockResolvedValue({});
      fireEvent.click(screen.getByRole('button', { name: 'list.retryAll' }));
      fireEvent.click(await screen.findByRole('button', { name: 'list.cancelUpload' }));
      await act(async () => finish({}));
      await waitFor(() => expect(screen.getByText('y.txt')).toHaveTextContent('list.unsent'));
      expect(screen.getByText('z.txt')).toHaveTextContent('list.unsent');
      await waitFor(() => expect(screen.getByRole('button', { name: 'menu.refresh' })).toBeEnabled());
      fireEvent.click(screen.getByRole('button', { name: 'list.retryAll' }));
      await waitFor(() => expect(uploadFile).toHaveBeenCalledTimes(3));
      expect(uploadFile.mock.calls.map(([url]) => url)).toEqual(Array(3).fill('/projects/1/storage/upload?prefix='));
    });
    it('starts nothing else while an upload into an empty folder runs, and says so', async () => {
      listPage.mockResolvedValue({ entries: [], nextCursor: null });
      let finish!: (value: object) => void;
      uploadFile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const { container } = render(); await screen.findByRole('heading', { name: 'list.empty' });
      // Two starts in one moment, before anything is drawn again.
      act(() => { choose(container, [new File(['a'], 'x.txt')]); choose(container, [new File(['b'], 'y.txt')]); });
      await waitFor(() => expect(uploadFile).toHaveBeenCalled());
      const empty = within(screen.getByRole('heading', { name: 'list.empty' }).parentElement!);
      expect(empty.getAllByRole('button').every((button) => (button as HTMLButtonElement).disabled)).toBe(true);
      expect(showToast).toHaveBeenCalledWith('list.busy');
      await act(async () => finish({}));
      await waitFor(() => expect(empty.getAllByRole('button')[0]).toBeEnabled());
      expect(uploadFile).toHaveBeenCalledTimes(1);
    });
    it('keeps earlier failures when another upload starts, and drops one that it sent to the same place', async () => {
      uploadFile.mockRejectedValue(new Error('down'));
      const { container } = render(); await findRow('folder');
      choose(container, [new File(['a'], 'x.txt'), new File(['a'], 'y.txt')]);
      await waitFor(() => expect(screen.getByText('y.txt')).toBeInTheDocument());
      await waitFor(() => expect(screen.getByRole('button', { name: 'menu.refresh' })).toBeEnabled());
      uploadFile.mockReset().mockResolvedValue({});
      choose(container, [new File(['a'], 'x.txt'), new File(['a'], 'z.txt')]);
      await waitFor(() => expect(screen.queryByText('x.txt')).toBeNull());
      expect(screen.getByText('y.txt')).toHaveTextContent('down');
      expect(screen.queryByText('z.txt')).toBeNull();
      await waitFor(() => expect(screen.getByRole('button', { name: 'list.dismissFailures' })).toBeInTheDocument());
      fireEvent.click(screen.getByRole('button', { name: 'list.dismissFailures' }));
      expect(screen.queryByRole('alert')).toBeNull();
    });
    it('names the folders once they differ, and sends each failure to its own', async () => {
      const upload = async (container: HTMLElement, target: string, name: string) => {
        fireEvent.contextMenu(row(target)); fireEvent.click(screen.getByRole('menuitem', { name: 'menu.uploadHere' }));
        choose(container, [new File(['a'], name)]);
        await waitFor(() => expect(screen.getByRole('alert')).toHaveTextContent(name));
        await waitFor(() => expect(screen.getByRole('button', { name: 'menu.refresh' })).toBeEnabled());
      };
      listPage.mockResolvedValue({ entries: [FOLDER, { name: 'other', path: 'other/', type: 'directory' }], nextCursor: null });
      uploadFile.mockRejectedValue(new Error('down'));
      const { container } = render(); await findRow('folder');
      await upload(container, 'folder', 'same.txt');
      await upload(container, 'other', 'same.txt');
      expect(screen.getByRole('alert')).toHaveTextContent('/folder/same.txt');
      expect(screen.getByRole('alert')).toHaveTextContent('/other/same.txt');
      uploadFile.mockReset().mockResolvedValue({});
      fireEvent.click(screen.getByRole('button', { name: 'list.retryAll' }));
      await waitFor(() => expect(screen.queryByRole('alert')).toBeNull());
      expect(uploadFile.mock.calls.map(([url]) => url)).toEqual(['/projects/1/storage/upload?prefix=folder%2F', '/projects/1/storage/upload?prefix=other%2F']);
    });
    it('keeps the reason of an item that could not be read when the upload is stopped before it', async () => {
      let finish!: (value: object) => void;
      uploadFile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const { container } = render(); await findRow('folder');
      const item = (file: File | null) => ({ kind: 'file', getAsFile: () => file });
      fireEvent.drop(container.querySelector('.storage-panel')!, { dataTransfer: { types: ['Files'], items: [item(new File(['a'], 'x.txt')), item(null), item(new File(['b'], 'y.txt'))] } });
      fireEvent.click(await screen.findByRole('button', { name: 'list.cancelUpload' }));
      await act(async () => finish({}));
      const alert = await screen.findByRole('alert');
      expect(alert).toHaveTextContent('Unable to read dropped item');
      expect(screen.getByText('y.txt')).toHaveTextContent('list.unsent');
    });
    it('keeps a typed name that cannot be used while an upload runs', async () => {
      let finish!: (value: object) => void;
      uploadFile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const { container } = render(); await findRow('folder');
      fireEvent.click(screen.getByRole('button', { name: 'menu.newFolder' }));
      const field = screen.getByRole('textbox', { name: 'explorer.newFolder' });
      fireEvent.change(field, { target: { value: 'new' } });
      choose(container, [new File(['a'], 'x.txt')]);
      await waitFor(() => expect(uploadFile).toHaveBeenCalled());
      fireEvent.keyDown(field, { key: 'Enter' });
      expect(showToast).toHaveBeenCalledWith('list.busy');
      expect(create).not.toHaveBeenCalled();
      expect(field).toHaveValue('new');
      await act(async () => finish({}));
      fireEvent.keyDown(field, { key: 'Enter' });
      await waitFor(() => expect(create).toHaveBeenCalledWith('new/', 'directory'));
    });
    it('shows image previews while sending and releases them', async () => {
      const revoke = vi.fn();
      vi.stubGlobal('URL', Object.assign(URL, { createObjectURL: vi.fn().mockReturnValue('blob:preview'), revokeObjectURL: revoke }));
      let finish!: (value: object) => void;
      uploadFile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      try {
        const { container } = render(); await findRow('folder');
        choose(container, [new File(['x'], 'image.png', { type: 'image/png' })]);
        expect((await screen.findByAltText('image.png')).parentElement).toHaveClass('upload-previews');
        finish({});
        await waitFor(() => expect(revoke).toHaveBeenCalledWith('blob:preview'));
      } finally { vi.unstubAllGlobals(); }
    });
    it('reports a file drop while an operation is busy', async () => {
      let finish!: (value: object) => void;
      uploadFile.mockImplementationOnce(() => new Promise((resolve) => { finish = resolve; }));
      const { container } = render(); await findRow('folder');
      choose(container, [new File(['x'], 'x.txt')]);
      await waitFor(() => expect(uploadFile).toHaveBeenCalled());
      fireEvent.drop(container.querySelector('.storage-panel')!, { dataTransfer: { types: ['Files'] } });
      expect(showToast).toHaveBeenCalledWith('list.busy');
      finish({});
    });
  });

  describe('on a phone', () => {
    beforeEach(() => useScreen(true));
    const sheetNames = () => within(screen.getAllByRole('dialog').at(-1)!).getAllByRole('button').map((item) => item.textContent);
    it('opens the same actions in a sheet, from the button and with a long press', async () => {
      render();
      fireEvent.click(within(await findRow('a.txt')).getByRole('button', { name: 'menu.for a.txt' }));
      const names = ['menu.select', 'menu.open', 'menu.download', 'menu.copyUrl', 'menu.rename', 'menu.move', 'menu.info', 'menu.delete'];
      expect(screen.getByRole('dialog', { name: 'a.txt' })).toBeInTheDocument();
      expect(sheetNames()).toEqual(names);
      expect(screen.queryByRole('menu')).toBeNull();
      vi.useFakeTimers();
      try {
        fireEvent.touchStart(row('folder'), { touches: [{ clientX: 1, clientY: 1 }] });
        act(() => vi.advanceTimersByTime(600));
        expect(fireEvent.touchEnd(row('folder'))).toBe(false);
      } finally { vi.useRealTimers(); }
      expect(screen.getByRole('dialog', { name: 'folder' })).toBeInTheDocument();
    });
    it('selects by tapping in the select mode, with the bar from the first entry, until it is left', async () => {
      const preview = vi.fn();
      render({ onFilePreview: preview });
      expect(within(await findRow('a.txt')).queryByRole('checkbox')).toBeNull();
      fireEvent.click(within(row('a.txt')).getByRole('button'));
      fireEvent.click(screen.getByRole('button', { name: 'menu.select' }));
      expect(screen.getByText('selection.count 1', { selector: '.storage-selection-count' })).toBeInTheDocument();
      expect(screen.getAllByRole('checkbox')).toHaveLength(3);
      fireEvent.click(row('b.txt'));
      expect(isSelected('b.txt')).toBe(true);
      expect(preview).not.toHaveBeenCalled();
      fireEvent.click(screen.getByRole('button', { name: 'menu.clearSelection' }));
      fireEvent.click(row('b.txt'));
      expect(preview).toHaveBeenCalledOnce();
    });
    it('leaves the select mode with Escape also when nothing is selected', async () => {
      render();
      fireEvent.click(within(await findRow('a.txt')).getByRole('button'));
      fireEvent.click(screen.getByRole('button', { name: 'menu.select' }));
      fireEvent.click(row('a.txt'));
      expect(screen.getByText('selection.count 0')).toBeInTheDocument();
      await focusRow('a.txt'); press('Escape');
      expect(screen.queryByRole('group', { name: 'selection.label' })).toBeNull();
      expect(screen.queryAllByRole('checkbox')).toHaveLength(0);
    });
    it('focuses the sheet, keeps Tab inside, and returns the focus on cancel', async () => {
      render();
      const more = within(await findRow('a.txt')).getByRole('button');
      act(() => more.focus()); fireEvent.click(more);
      expect(screen.getByRole('dialog', { name: 'a.txt' })).toHaveFocus();
      fireEvent.click(screen.getByRole('button', { name: 'menu.move' }));
      const dialog = within(screen.getByRole('dialog', { name: 'move.titleOne a.txt' }));
      expect(dialog.getByRole('button', { name: 'list.cancel' })).toHaveFocus();
      await dialog.findByRole('button', { name: 'folder' });
      const close = dialog.getByRole('button', { name: 'actions.close' });
      act(() => close.focus());
      press('Tab', { shiftKey: true });
      expect(dialog.getAllByRole('button').filter((item) => !(item as HTMLButtonElement).disabled).at(-1)).toHaveFocus();
      press('Tab'); expect(close).toHaveFocus();
      fireEvent.click(dialog.getByRole('button', { name: 'list.cancel' }));
      expect(more).toHaveFocus();
    });
    it('focuses a row that stays after a move', async () => {
      render();
      const more = within(await findRow('a.txt')).getByRole('button');
      act(() => more.focus()); fireEvent.click(more);
      fireEvent.click(screen.getByRole('button', { name: 'menu.move' }));
      const dialog = within(screen.getByRole('dialog', { name: 'move.titleOne a.txt' }));
      fireEvent.click(await dialog.findByRole('button', { name: 'folder' }));
      await waitFor(() => expect(dialog.getByRole('button', { name: 'list.moveHere' })).toBeEnabled());
      listPage.mockResolvedValue({ entries: [FOLDER, OTHER], nextCursor: null });
      fireEvent.click(dialog.getByRole('button', { name: 'list.moveHere' }));
      await waitFor(() => expect(row('b.txt')).toHaveFocus());
    });
    it('gives a rename chosen in the sheet the focus', async () => {
      render();
      const more = within(await findRow('a.txt')).getByRole('button');
      act(() => more.focus()); fireEvent.click(more);
      fireEvent.click(screen.getByRole('button', { name: 'menu.rename' }));
      expect(screen.getByRole('textbox', { name: 'menu.rename' })).toHaveFocus();
    });
    it('does not drag', async () => { render(); expect((await findRow('a.txt')).draggable).toBe(false); });
  });

  describe('on a wide screen without hover (a tablet)', () => {
    beforeEach(() => useScreen(false, false));
    it('offers the select mode in the menu and selects by tapping', async () => {
      const preview = vi.fn();
      render({ onFilePreview: preview });
      fireEvent.contextMenu(await findRow('a.txt'));
      expect(menuNames()[0]).toBe('menu.select');
      fireEvent.click(screen.getByRole('menuitem', { name: 'menu.select' }));
      fireEvent.click(row('b.txt'));
      expect([isSelected('a.txt'), isSelected('b.txt')]).toEqual([true, true]);
      expect(preview).not.toHaveBeenCalled();
      await focusRow('b.txt'); press('Escape');
      expect(screen.queryByRole('group', { name: 'selection.label' })).toBeNull();
      fireEvent.click(row('b.txt'));
      expect(preview).toHaveBeenCalledOnce();
    });
    it('does not pick a row up with the press that opens the menu', async () => {
      render();
      const target = await findRow('a.txt');
      const dataTransfer = { types: [], setData: vi.fn(), setDragImage: vi.fn(), effectAllowed: '' };
      fireEvent.touchStart(target, { touches: [{ clientX: 1, clientY: 1 }] });
      expect(fireEvent.dragStart(target, { dataTransfer })).toBe(false);
      expect(dataTransfer.setData).not.toHaveBeenCalled();
      fireEvent.pointerDown(target);
      expect(fireEvent.dragStart(target, { dataTransfer })).toBe(true);
    });
  });
});
