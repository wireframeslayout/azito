// @vitest-environment jsdom
import { fireEvent, render, screen, waitFor, within } from '@testing-library/react';
import { describe, expect, it, vi } from 'vitest';
import type { FilesBackend } from './backend/FilesBackend';
import { TextFileEditor } from './TextFileEditor';
import { testViewerFile } from '../preview/testViewerFile';

vi.mock('react-i18next', async (importOriginal) => ({ ...(await importOriginal<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
vi.mock('../ui/Overlay', () => ({ Overlay: ({ children }: { children: React.ReactNode }) => <div>{children}</div> }));
const confirm = vi.hoisted(() => vi.fn(async (_options: unknown) => true));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
const mobile = vi.hoisted(() => ({ value: false }));
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => mobile.value }));
vi.mock('../../hooks/useVirtualKeyboard', () => ({ useVirtualKeyboard: () => false }));
const matching = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../utils/matchLines', async (original) => {
  const actual = await original<typeof import('../../utils/matchLines')>();
  return { matchLines: (before: readonly string[], after: readonly string[]) => { matching.calls++; return actual.matchLines(before, after); } };
});
vi.mock('../editor/CodeEditorView', () => ({ default: ({ value, onChange }: { value: string; onChange: (value: string) => void }) => <textarea aria-label="editor" value={value} onChange={(event) => onChange(event.target.value)} /> }));
vi.mock('../editor/EditorStatusBar', () => ({ default: () => null }));

describe('TextFileEditor', () => {
  it('restores edited content from the menu after confirmation and shows metadata in the info dialog', async () => {
    const backend: FilesBackend = { source: 'restore', read: vi.fn(async () => ({ kind: 'text' as const, content: 'base', version: 'v1', language: 'text' })), save: vi.fn(), list: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(), download: vi.fn() };
    render(<TextFileEditor backend={backend} path="file" file={testViewerFile('file')} />);
    const editor = await screen.findByRole('textbox', { name: 'editor' });
    const openMenu = () => fireEvent.click(screen.getByRole('button', { name: 'viewer.more' }));
    expect(screen.queryByRole('button', { name: 'editor.save' })).toBeNull();
    openMenu();
    expect((screen.getByRole('menuitem', { name: 'editor.restore' }) as HTMLButtonElement).disabled).toBe(true);
    fireEvent.click(screen.getByRole('menuitem', { name: 'viewer.info.title' }));
    expect(screen.getByText('UTF-8')).toBeTruthy();
    fireEvent.change(editor, { target: { value: 'one\ntwo\n' } });
    expect(screen.getByRole('button', { name: 'editor.save' })).toBeTruthy();
    openMenu();
    fireEvent.click(screen.getByRole('menuitem', { name: 'editor.restore' }));
    await waitFor(() => expect((screen.getByRole('textbox', { name: 'editor' }) as HTMLTextAreaElement).value).toBe('base'));
    expect(screen.queryByRole('button', { name: 'editor.save' })).toBeNull();
  });
  it('retains local text and presents a comparison when saving conflicts', async () => {
    const backend: FilesBackend = {
      source: 'test',
      read: vi.fn(async () => ({ kind: 'text' as const, content: 'base', version: 'v1', language: 'text' })),
      save: vi.fn(async () => ({ kind: 'conflict' as const, latest: { kind: 'text' as const, content: 'remote', version: 'v2', language: 'text' } })),
      list: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(), download: vi.fn(),
    };
    render(<TextFileEditor backend={backend} path="file" file={testViewerFile('file')} />);
    const editor = await screen.findByRole('textbox', { name: 'editor' });
    fireEvent.change(editor, { target: { value: 'local' } });
    fireEvent.click(screen.getByRole('button', { name: 'editor.save' }));
    await waitFor(() => expect(screen.getAllByRole('status').some((element) => element.getAttribute('aria-live') === 'polite' && element.textContent === 'editor.conflict')).toBe(true));
    fireEvent.click(screen.getByRole('button', { name: 'editor.diff' }));
    expect(screen.getByText('- remote')).toBeTruthy();
    expect(screen.getByText('+ local')).toBeTruthy();
    expect((editor as HTMLTextAreaElement).value).toBe('local');
  });
  it('says a stored file that is gone cannot be made again, and offers to copy the text', async () => {
    const writeText = vi.fn(async () => {});
    vi.stubGlobal('navigator', { ...navigator, clipboard: { writeText } });
    const backend: FilesBackend = {
      source: 'storage',
      read: vi.fn(async () => ({ kind: 'text' as const, content: 'base', version: 'v1', language: 'text' })),
      save: vi.fn(async () => ({ kind: 'conflict' as const, latest: null, gone: 'lost' as const })),
      list: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(), download: vi.fn(),
    };
    render(<TextFileEditor backend={backend} path="file" file={testViewerFile('file')} />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'editor' }), { target: { value: 'local' } });
    fireEvent.click(screen.getByRole('button', { name: 'editor.save' }));
    expect((await screen.findAllByText('editor.goneLost')).length).toBeGreaterThan(0);
    expect(screen.queryByRole('button', { name: 'editor.overwrite' })).toBeNull();
    expect(screen.queryByRole('button', { name: 'editor.recreate' })).toBeNull();
    fireEvent.click(screen.getByRole('button', { name: 'editor.copyText' }));
    await waitFor(() => expect(writeText).toHaveBeenCalledWith('local'));
    vi.unstubAllGlobals();
  });
  it('ignores Ctrl+S while the file is unchanged or a conflict is unresolved', async () => {
    const backend: FilesBackend = {
      source: 'test',
      read: vi.fn(async () => ({ kind: 'text' as const, content: 'base', version: 'v1', language: 'text' })),
      save: vi.fn(async () => ({ kind: 'conflict' as const, latest: null })),
      list: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(), download: vi.fn(),
    };
    render(<TextFileEditor backend={backend} path="file" file={testViewerFile('file')} />);
    const editor = await screen.findByRole('textbox', { name: 'editor' });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    expect(backend.save).not.toHaveBeenCalled();
    fireEvent.change(editor, { target: { value: 'local' } });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    await waitFor(() => expect(screen.getByText('editor.latestUnavailable')).toBeTruthy());
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    expect(backend.save).toHaveBeenCalledTimes(1);
  });
  it('explains an oversized file in the UI language and offers its download', async () => {
    const download = vi.fn(async () => new Blob(['x']));
    const backend: FilesBackend = {
      source: 'test',
      read: vi.fn(async () => ({ kind: 'unavailable' as const, code: 'too_large' as const, message: 'File exceeds 500 KiB' })),
      save: vi.fn(), list: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(), download,
    };
    const file = testViewerFile('file');
    render(<TextFileEditor backend={backend} path="file" file={file} />);
    const notice = (await screen.findByText('editor.unavailable.too_large')).closest('[role="status"]');
    expect(notice).not.toBeNull();
    fireEvent.click(within(notice as HTMLElement).getByRole('button', { name: 'explorer.download' }));
    expect(file.download).toHaveBeenCalledTimes(1);
    expect(screen.queryByText('File exceeds 500 KiB')).toBeNull();
    expect(screen.queryByRole('textbox', { name: 'editor' })).toBeNull();
  });
  it('hides split mode on mobile', async () => {
    mobile.value = true;
    localStorage.setItem('azito-md-view-mode', 'split');
    const backend: FilesBackend = { source: 'mobile', read: vi.fn(async () => ({ kind: 'text' as const, content: 'md', version: 'v', language: 'markdown' })), save: vi.fn(), list: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(), download: vi.fn() };
    render(<TextFileEditor backend={backend} path="a.md" file={testViewerFile('a.md')} />);
    await screen.findByRole('textbox', { name: 'editor' });
    expect(screen.queryByText('explorer.splitView')).toBeNull();
    mobile.value = false;
  });

  it('saves from the focused Markdown preview', async () => {
    localStorage.setItem('azito-md-view-mode', 'source');
    const backend: FilesBackend = { source: 'preview', read: vi.fn(async () => ({ kind: 'text' as const, content: 'base', version: 'v', language: 'markdown' })), save: vi.fn(async () => ({ kind: 'saved' as const, version: 'v2' })), list: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(), download: vi.fn() };
    render(<TextFileEditor backend={backend} path="a.md" file={testViewerFile('a.md')} />);
    const editor = await screen.findByRole('textbox', { name: 'editor' });
    fireEvent.change(editor, { target: { value: 'edited' } });
    fireEvent.click(screen.getByRole('tab', { name: 'explorer.previewView' }));
    const preview = screen.getByText('edited').closest('[tabindex="0"]');
    expect(preview).not.toBeNull();
    fireEvent.keyDown(preview!, { key: 's', metaKey: true });
    await waitFor(() => expect(backend.save).toHaveBeenCalledTimes(1));
  });

});

/** A mixed file of four lines said over and over, and a rewrite too large to tell its lines apart. */
function unmatchable() {
  let state = 7;
  const lines = () => Array.from({ length: 30_000 }, () => ['', '}', 'a', 'return;'][(state = (Math.imul(state, 1664525) + 1013904223) >>> 0) >>> 30]);
  const opened = lines().map((line, index) => line + (index % 3 ? '\r\n' : '\n')).join('');
  return { opened, written: lines().slice(1).join('\n') };
}

describe('TextFileEditor and line endings', () => {
  const conflicting = (opened: string, latest: string) => ({
    source: 'eol',
    read: vi.fn(async () => ({ kind: 'text' as const, content: opened, version: 'v1', language: 'text' })),
    save: vi.fn(async () => ({ kind: 'conflict' as const, latest: { kind: 'text' as const, content: latest, version: 'v2', language: 'text' } })),
    list: vi.fn(), create: vi.fn(), rename: vi.fn(), delete: vi.fn(), download: vi.fn(),
  });
  const saveAndCompare = async (backend: FilesBackend, written: string) => {
    render(<TextFileEditor backend={backend} path="file" file={testViewerFile('file')} />);
    fireEvent.change(await screen.findByRole('textbox', { name: 'editor' }), { target: { value: written } });
    fireEvent.click(screen.getByRole('button', { name: 'editor.save' }));
    fireEvent.click(await screen.findByRole('button', { name: 'editor.diff' }));
  };

  it('says once that every line\'s ending changes, without listing the lines', async () => {
    const backend = conflicting('a\r\nb\r\n', 'a\nmine\n');
    await saveAndCompare(backend, 'a\nmine\n');
    expect(screen.getByText('editor.allLineEndings')).toBeTruthy();
    expect(screen.queryByText('editor.latest')).toBeNull();
    expect(backend.save).toHaveBeenCalledWith('file', 'a\r\nmine\r\n', 'v1', false);
  });
  it('marks the lines whose ending alone differs', async () => {
    await saveAndCompare(conflicting('a\r\nb\nc', 'a\nb\nc'), 'a\nb\nC');
    expect(screen.queryByText('editor.allLineEndings')).toBeNull();
    expect(screen.getByText('LF')).toBeTruthy();
    expect(screen.getByText('CRLF')).toBeTruthy();
  });
  it('asks once for one press of Ctrl+S that reaches the handler twice', async () => {
    const { opened, written } = unmatchable();
    const backend = conflicting(opened, '');
    render(<TextFileEditor backend={backend} path="file" file={testViewerFile('file')} />);
    const editor = await screen.findByRole('textbox', { name: 'editor' });
    fireEvent.change(editor, { target: { value: written } });
    let answer!: (yes: boolean) => void;
    confirm.mockClear();
    matching.calls = 0;
    confirm.mockImplementationOnce(() => new Promise<boolean>((resolve) => { answer = resolve; }));
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    fireEvent.keyDown(editor, { key: 's', ctrlKey: true });
    expect(confirm).toHaveBeenCalledTimes(1);
    answer(true);
    await waitFor(() => expect(backend.save).toHaveBeenCalledTimes(1));
    // The question and the save are answered by one matching.
    expect(matching.calls).toBe(1);
  });
  it('asks before a mixed file is saved with one ending', async () => {
    const { opened, written } = unmatchable();
    const backend = conflicting(opened, '');
    render(<TextFileEditor backend={backend} path="file" file={testViewerFile('file')} />);
    const editor = await screen.findByRole('textbox', { name: 'editor' });
    fireEvent.change(editor, { target: { value: written } });
    confirm.mockResolvedValueOnce(false);
    fireEvent.click(screen.getByRole('button', { name: 'editor.save' }));
    await waitFor(() => expect(confirm).toHaveBeenLastCalledWith(expect.objectContaining({ title: 'editor.unifyEndings.title' })));
    expect(backend.save).not.toHaveBeenCalled();
    fireEvent.click(screen.getByRole('button', { name: 'editor.save' }));
    await waitFor(() => expect(backend.save).toHaveBeenCalledTimes(1));
  });
});
