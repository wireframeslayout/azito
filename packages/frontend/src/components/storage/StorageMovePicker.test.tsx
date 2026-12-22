import { useState } from 'react';
import { act, fireEvent, render, screen, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { HotkeyProvider } from '../../hooks/useHotkeys';
import type { FileEntry } from '../files/backend/FilesBackend';
import type { StorageFilesBackend } from '../files/backend/StorageFilesBackend';
import { StorageMovePicker } from './StorageMovePicker';

vi.mock('react-i18next', async (original) => ({ ...await original<typeof import('react-i18next')>(), useTranslation: () => ({ t: (key: string) => key }) }));
const listPage = vi.fn();
const create = vi.fn();
const backend = { source: 'storage:1', listPage, create } as unknown as StorageFilesBackend;
const folder: FileEntry = { name: 'docs', path: 'docs/', type: 'directory' };
const other: FileEntry = { name: 'other', path: 'other/', type: 'directory' };
const onMove = vi.fn();
function Harness({ moving = [folder] }: { moving?: FileEntry[] }) {
  const [open, setOpen] = useState(false);
  return <HotkeyProvider><button onClick={() => setOpen(true)}>open</button>{open && <StorageMovePicker backend={backend} entries={moving} initialPath="" mobile={false} onCreateFolder={(path) => create(path, 'directory')} onMove={onMove} onCancel={() => setOpen(false)} />}</HotkeyProvider>;
}
function open() {
  render(<Harness />);
  const trigger = screen.getByRole('button', { name: 'open' });
  trigger.focus(); fireEvent.click(trigger);
  return trigger;
}

describe('StorageMovePicker', () => {
  beforeEach(() => { vi.clearAllMocks(); listPage.mockResolvedValue({ entries: [folder, other], nextCursor: null }); create.mockResolvedValue('new/'); });
  it('focuses the dialog, says why a move to the same place is off, closes on Escape and restores focus', async () => {
    const trigger = open();
    expect(screen.getByRole('dialog')).toBeInTheDocument();
    expect(screen.getByRole('button', { name: 'list.cancel' })).toHaveFocus();
    const move = screen.getByRole('button', { name: 'list.moveHere' });
    expect(move).toBeDisabled();
    expect(move).toHaveAccessibleDescription('move.blocked.same');
    await screen.findByRole('button', { name: 'other' });
    fireEvent.keyDown(document, { key: 'Escape' });
    await waitFor(() => expect(screen.queryByRole('dialog')).not.toBeInTheDocument());
    await waitFor(() => expect(trigger).toHaveFocus());
  });
  it('does not open the folder that is being moved', async () => {
    open();
    expect(await screen.findByRole('button', { name: /^docs/ })).toBeDisabled();
    fireEvent.click(screen.getByRole('button', { name: 'other' }));
    await waitFor(() => expect(screen.getByRole('button', { name: 'list.moveHere' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'list.moveHere' }));
    expect(onMove).toHaveBeenCalledWith('other/');
  });
  it('makes a folder on the spot and goes into it', async () => {
    open();
    await screen.findByRole('button', { name: 'other' });
    fireEvent.click(screen.getByRole('button', { name: 'menu.newFolder' }));
    const field = screen.getByRole('textbox');
    fireEvent.change(field, { target: { value: 'new' } });
    fireEvent.keyDown(field, { key: 'Enter' });
    await waitFor(() => expect(create).toHaveBeenCalledWith('new/', 'directory'));
    await waitFor(() => expect(listPage).toHaveBeenLastCalledWith('new/', null));
  });
  it('does not go back to a folder made slowly once another place was chosen, and does not move meanwhile', async () => {
    let finish!: (path: string) => void;
    create.mockReturnValue(new Promise((resolve) => { finish = resolve; }));
    open();
    await screen.findByRole('button', { name: 'other' });
    fireEvent.click(screen.getByRole('button', { name: 'menu.newFolder' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    fireEvent.click(screen.getByRole('button', { name: 'other' }));
    await waitFor(() => expect(listPage).toHaveBeenLastCalledWith('other/', null));
    expect(screen.getByRole('button', { name: 'list.moveHere' })).toBeDisabled();
    await act(async () => finish('new/'));
    expect(listPage).toHaveBeenLastCalledWith('other/', null);
    await waitFor(() => expect(screen.getByRole('button', { name: 'list.moveHere' })).toBeEnabled());
    fireEvent.click(screen.getByRole('button', { name: 'list.moveHere' }));
    expect(onMove).toHaveBeenCalledWith('other/');
  });
  it('shows why a folder could not be made', async () => {
    create.mockRejectedValue(new Error('exists'));
    open();
    await screen.findByRole('button', { name: 'other' });
    fireEvent.click(screen.getByRole('button', { name: 'menu.newFolder' }));
    fireEvent.change(screen.getByRole('textbox'), { target: { value: 'new' } });
    fireEvent.keyDown(screen.getByRole('textbox'), { key: 'Enter' });
    expect(await screen.findByRole('alert')).toHaveTextContent('exists');
  });
});
