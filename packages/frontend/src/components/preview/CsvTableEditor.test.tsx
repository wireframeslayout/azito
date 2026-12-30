// @vitest-environment jsdom
import { render, screen, fireEvent, waitFor, within } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { cleanup } from '@testing-library/react';
import type { BinaryFilesBackend } from '../files/backend/FilesBackend';
import { CsvTableEditor } from './CsvTableEditor';
import { testViewerFile } from './testViewerFile';
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => async () => true }));
const matching = vi.hoisted(() => ({ calls: 0 }));
vi.mock('../../utils/matchLines', async (original) => {
  const actual = await original<typeof import('../../utils/matchLines')>();
  return { matchLines: (before: readonly string[], after: readonly string[]) => { matching.calls++; return actual.matchLines(before, after); } };
});
vi.mock('../../hooks/useIsMobile', () => ({ useIsMobile: () => false }));
vi.mock('react-i18next', async (original) => ({ ...(await original<typeof import('react-i18next')>()), useTranslation: () => ({ t: (key: string) => key, i18n: { language: 'en' } }) }));
afterEach(cleanup);

it('edits a cell and saves the edited UTF-8 bytes', async () => {
  const saveBinary = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a,b\r\nc,d'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  const input = await screen.findByLabelText('1, 1');
  expect(screen.getByRole('grid')).toBeInTheDocument();
  input.focus();
  fireEvent.keyDown(input, { key: 'ArrowRight' });
  expect(screen.getByLabelText('1, 2')).toHaveFocus();
  fireEvent.change(input, { target: { value: 'updated' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).not.toBeDisabled());
  fireEvent.click(screen.getByRole('button', { name: 'office.save' }));
  await waitFor(() => expect(saveBinary).toHaveBeenCalled());
  expect(new TextDecoder().decode(saveBinary.mock.calls[0][1])).toBe('updated,b\r\nc,d');
});

it('converts the current cells when changing delimiter, retaining pending edits and BOM', async () => {
  const saveBinary = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('\ufeff"a,b",c\r\nd,e'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  fireEvent.change(await screen.findByLabelText('1, 2'), { target: { value: 'changed' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  chooseDelimiter(';');
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  expect(screen.getByLabelText('1, 1')).toHaveValue('a,b');
  expect(screen.getByLabelText('1, 2')).toHaveValue('changed');
  fireEvent.click(screen.getByRole('button', { name: 'office.save' }));
  await waitFor(() => expect(saveBinary).toHaveBeenCalled());
  expect(Array.from(saveBinary.mock.calls[0][1])).toEqual(Array.from(new TextEncoder().encode('\ufeffa,b;changed\r\nd;e')));
});

it('marks a delimiter-only conversion dirty and saves it', async () => {
  const saveBinary = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a,b\nc,d'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  await screen.findByLabelText('1, 1');
  chooseDelimiter('office.tab');
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'office.save' }));
  await waitFor(() => expect(saveBinary).toHaveBeenCalled());
  expect(new TextDecoder().decode(saveBinary.mock.calls[0][1])).toBe('a\tb\nc\td');
});

it('disables delimiter conversion and editing when the preview is truncated', async () => {
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode(Array.from({ length: 101 }, () => 'x').join(',')), version: 'v1' }), saveBinary: vi.fn() } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  expect(await screen.findByLabelText('1, 1')).toHaveAttribute('readonly');
  fireEvent.click(screen.getByRole('button', { name: 'viewer.more' }));
  expect(screen.getByRole('menuitemradio', { name: 'office.delimiter: ;' })).toBeDisabled();
  expect(screen.queryByRole('button', { name: 'office.save' })).toBeNull();
});

it('uses a tab delimiter for TSV even when detection is ambiguous', async () => {
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a,b'), version: 'v1' }), saveBinary: vi.fn() } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.tsv" file={testViewerFile('a.tsv')} />);
  expect(await screen.findByLabelText('1, 1')).toHaveValue('a,b');
  fireEvent.click(screen.getByRole('button', { name: 'viewer.more' }));
  expect(screen.getByRole('menuitemradio', { name: 'office.delimiter: office.tab' })).toHaveAttribute('aria-checked', 'true');
});

it('adds and deletes rows and columns from the cell menu opened with the keyboard', async () => {
  const saveBinary = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a,b\nc,d'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  const choose = async (cell: string, item: string) => {
    fireEvent.contextMenu(await screen.findByLabelText(cell));
    fireEvent.click(screen.getByRole('menuitem', { name: item }));
  };
  await choose('2, 1', 'office.deleteRow');
  await choose('1, 2', 'office.deleteColumn');
  await choose('1, 1', 'office.addRow');
  await choose('1, 1', 'office.addColumn');
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'office.save' }));
  await waitFor(() => expect(saveBinary).toHaveBeenCalled());
  expect(new TextDecoder().decode(saveBinary.mock.calls[0][1])).toBe('a,\n,');
});

it('reports invalid UTF-8 explicitly', async () => {
  const backend = { source: 'test', readBinary: async () => ({ bytes: new Uint8Array([0xff]), version: 'v1' }), saveBinary: vi.fn() } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  expect(await screen.findByRole('alert')).toHaveTextContent('office.invalidUtf8');
});

it('saves only the editor containing the shortcut', async () => {
  const save1 = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const save2 = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const createBackend = (source: string, saveBinary: typeof save1) => ({ source, readBinary: async () => ({ bytes: new TextEncoder().encode('a,b\nc,d'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend);
  const { container } = render(<><CsvTableEditor backend={createBackend('first', save1)} path="first.csv" file={testViewerFile('first.csv')} /><CsvTableEditor backend={createBackend('second', save2)} path="second.csv" file={testViewerFile('second.csv')} /></>);
  await waitFor(() => expect(screen.getAllByLabelText('1, 1')).toHaveLength(2));
  const editors = container.querySelectorAll(':scope > .viewer');
  const first = await within(editors[0] as HTMLElement).findByLabelText('1, 1');
  const second = await within(editors[1] as HTMLElement).findByLabelText('1, 1');
  fireEvent.change(first, { target: { value: 'first edit' } });
  fireEvent.change(second, { target: { value: 'second edit' } });
  await waitFor(() => expect(within(editors[0] as HTMLElement).getByRole('button', { name: 'office.save' })).toBeEnabled());
  await waitFor(() => expect(within(editors[1] as HTMLElement).getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.keyDown(first, { key: 's', ctrlKey: true });
  await waitFor(() => expect(save1).toHaveBeenCalledTimes(1));
  expect(save2).not.toHaveBeenCalled();
  const outside = new KeyboardEvent('keydown', { key: 's', ctrlKey: true, cancelable: true, bubbles: true });
  window.dispatchEvent(outside);
  expect(outside.defaultPrevented).toBe(false);
});


it('keeps the edited cell focused after saving with Ctrl+S', async () => {
  const saveBinary = vi.fn(async () => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a,b'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  const cell = await screen.findByLabelText('1, 1');
  cell.focus();
  fireEvent.change(cell, { target: { value: 'updated' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.keyDown(cell, { key: 's', ctrlKey: true });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'office.save' })).toBeNull());
  expect(saveBinary).toHaveBeenCalledTimes(1);
  expect(cell).toHaveFocus();
  expect(screen.getByLabelText('1, 1')).toBe(cell);
});

function chooseDelimiter(name: string): void {
  fireEvent.click(screen.getByRole('button', { name: 'viewer.more' }));
  fireEvent.click(screen.getByRole('menuitemradio', { name: `office.delimiter: ${name}` }));
}

it('restores the loaded table from the menu', async () => {
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a,b'), version: 'v1' }), saveBinary: vi.fn() } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  fireEvent.change(await screen.findByLabelText('1, 1'), { target: { value: 'edited' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'viewer.more' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'editor.restore' }));
  await waitFor(() => expect(screen.getByLabelText('1, 1')).toHaveValue('a'));
  expect(screen.queryByRole('button', { name: 'office.save' })).toBeNull();
});

it('returns to a page that exists after restoring a table that had grown', async () => {
  const rows = Array.from({ length: 100 }, (_, index) => `r${index + 1}`).join('\n');
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode(rows), version: 'v1' }), saveBinary: vi.fn() } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  await screen.findByLabelText('1, 1');
  fireEvent.click(screen.getByRole('button', { name: 'viewer.more' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'office.addRow' }));
  fireEvent.click(await screen.findByRole('button', { name: 'office.next' }));
  expect(screen.getByLabelText('101, 1')).toBeInTheDocument();
  fireEvent.click(screen.getByRole('button', { name: 'viewer.more' }));
  fireEvent.click(screen.getByRole('menuitem', { name: 'editor.restore' }));
  await waitFor(() => expect(screen.getByLabelText('1, 1')).toBeInTheDocument());
});

it('keeps the focus in the bar when saving removes the save button', async () => {
  const saveBinary = vi.fn(async () => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  fireEvent.change(await screen.findByLabelText('1, 1'), { target: { value: 'b' } });
  const button = await waitFor(() => { const save = screen.getByRole('button', { name: 'office.save' }); expect(save).toBeEnabled(); return save; });
  button.focus();
  fireEvent.click(button);
  await waitFor(() => expect(screen.queryByRole('button', { name: 'office.save' })).toBeNull());
  expect(screen.getByRole('button', { name: 'viewer.more' })).toHaveFocus();
});

it.each([
  ['CRLF', 'a,b\r\nc,d\r\n', 'a,b\nX,d\n', 'a,b\r\nX,d\r\n'],
  ['mixed', 'a,b\r\nc,d\ne,f\r\n', 'a,b\nc,d\nX,f\n', 'a,b\r\nc,d\nX,f\r\n'],
])('keeps the line endings of a %s file edited as text', async (_name, opened, written, saved) => {
  const saveBinary = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode(opened), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  await screen.findByLabelText('1, 1');
  fireEvent.click(screen.getByRole('tab', { name: 'office.textView' }));
  fireEvent.change(screen.getByRole('textbox', { name: 'office.textView' }), { target: { value: written } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'office.save' }));
  await waitFor(() => expect(saveBinary).toHaveBeenCalled());
  expect(new TextDecoder().decode(saveBinary.mock.calls[0][1])).toBe(saved);
});

it('keeps each line\'s ending when a cell of a mixed file is edited, and nothing is unsaved once it is undone', async () => {
  const saveBinary = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a,b\r\nc,d\ne,f'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  const cell = await screen.findByLabelText('2, 1');
  expect(screen.getByLabelText('2, 2')).toHaveValue('d');
  fireEvent.change(cell, { target: { value: 'X' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.change(cell, { target: { value: 'c' } });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'office.save' })).toBeNull());
  fireEvent.change(cell, { target: { value: 'X' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'office.save' }));
  await waitFor(() => expect(saveBinary).toHaveBeenCalled());
  expect(new TextDecoder().decode(saveBinary.mock.calls[0][1])).toBe('a,b\r\nX,d\ne,f');
});

it('matches the lines of a mixed file when it is saved, not at each key typed as text', async () => {
  const saveBinary = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('\ufeffa,b\r\nc,d\ne,f'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  await screen.findByLabelText('1, 1');
  fireEvent.click(screen.getByRole('tab', { name: 'office.textView' }));
  const text = screen.getByRole('textbox', { name: 'office.textView' });
  matching.calls = 0;
  for (const typed of ['X', 'XY', 'XYZ']) fireEvent.change(text, { target: { value: `a,b\n${typed},d\ne,f` } });
  expect(matching.calls).toBe(0);
  // Typed back to what was saved, nothing is unsaved.
  fireEvent.change(text, { target: { value: 'a,b\nc,d\ne,f' } });
  await waitFor(() => expect(screen.queryByRole('button', { name: 'office.save' })).toBeNull());
  fireEvent.change(text, { target: { value: 'a,b\nXYZ,d\ne,f' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'office.save' }));
  await waitFor(() => expect(saveBinary).toHaveBeenCalled());
  expect(matching.calls).toBe(1);
  expect(Array.from(saveBinary.mock.calls[0][1])).toEqual(Array.from(new TextEncoder().encode('\ufeffa,b\r\nXYZ,d\ne,f')));
});

it('keeps the CR endings of a CR-only file edited in the table', async () => {
  const saveBinary = vi.fn(async (_path: string, _bytes: Uint8Array) => ({ kind: 'saved' as const, version: 'v2' }));
  const backend = { source: 'test', readBinary: async () => ({ bytes: new TextEncoder().encode('a,b\rc,d'), version: 'v1' }), saveBinary } as unknown as BinaryFilesBackend;
  render(<CsvTableEditor backend={backend} path="a.csv" file={testViewerFile('a.csv')} />);
  fireEvent.change(await screen.findByLabelText('2, 1'), { target: { value: 'X' } });
  await waitFor(() => expect(screen.getByRole('button', { name: 'office.save' })).toBeEnabled());
  fireEvent.click(screen.getByRole('button', { name: 'office.save' }));
  await waitFor(() => expect(saveBinary).toHaveBeenCalled());
  expect(new TextDecoder().decode(saveBinary.mock.calls[0][1])).toBe('a,b\rX,d');
});
