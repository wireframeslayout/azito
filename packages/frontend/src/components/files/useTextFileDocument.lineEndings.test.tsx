// @vitest-environment jsdom
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callApiWithStatusAt } from '../../api/contractClient';
import type { FilesBackend, FileReadResult } from './backend/FilesBackend';
import { StorageFilesBackend } from './backend/StorageFilesBackend';
import { useTextFileDocument } from './useTextFileDocument';

vi.mock('../../api/contractClient', () => ({ callApiWithStatusAt: vi.fn(), contractPathAt: (_key: string, path: string) => path }));

type Text = Extract<FileReadResult, { kind: 'text' }>;
const file = (content: string, version = 'v1'): Text => ({ kind: 'text', content, language: 'text', version });

async function open(read: FilesBackend['read'], save = vi.fn<FilesBackend['save']>().mockResolvedValue({ kind: 'saved', version: 'v9' })) {
  const backend = { source: 'eol', read, save };
  const hook = renderHook(() => useTextFileDocument(backend, 'file'));
  await waitFor(() => expect(hook.result.current.document).not.toBeNull());
  const write = (text: string) => act(() => hook.result.current.change(text));
  const send = (force = false) => act(async () => { await hook.result.current.save(force); });
  const sent = () => save.mock.calls.at(-1)![1];
  return { result: hook.result, save, write, send, sent };
}

describe('line endings of the document being written', () => {
  it('writes with LF, is not unsaved until something differs, and saves with the file\'s kind', async () => {
    const { result, write, send, sent } = await open(async () => file('a\r\nb\r\n'));
    expect(result.current.content).toBe('a\nb\n');
    expect(result.current.dirty).toBe(false);
    write('a\nB\n');
    expect(result.current.dirty).toBe(true);
    write('a\nb\n');
    expect(result.current.dirty).toBe(false);
    write('a\nB\n');
    await send();
    expect(sent()).toBe('a\r\nB\r\n');
    expect(result.current.document?.content).toBe('a\r\nB\r\n');
    expect(result.current.dirty).toBe(false);
  });

  it('takes the next save\'s endings from what was last saved', async () => {
    const { write, send, sent } = await open(async () => file('a\r\nb\nc'));
    write('a\nnew\nb\nc');
    await send();
    expect(sent()).toBe('a\r\nnew\r\nb\nc');
    write('new\nb\nc');
    await send();
    expect(sent()).toBe('new\r\nb\nc');
  });

  it('restores the text with LF', async () => {
    const { result, write } = await open(async () => file('a\r\nb'));
    write('x');
    act(() => { result.current.restore(); });
    expect(result.current.content).toBe('a\nb');
    expect(result.current.dirty).toBe(false);
  });

  it('forces a save over another\'s change with the endings this one was opened with, also to make a file again', async () => {
    for (const gone of [undefined, 'recreatable' as const]) {
      const save = vi.fn<FilesBackend['save']>()
        .mockResolvedValueOnce({ kind: 'conflict', latest: gone ? null : file('theirs\n', 'v2'), gone })
        .mockResolvedValue({ kind: 'saved', version: 'v3' });
      const { write, send, sent } = await open(async () => file('a\r\nb'), save);
      write('a\nmine');
      await send();
      await send(true);
      expect(sent()).toBe('a\r\nmine');
    }
  });

  it('takes the new file\'s kind after reading it again', async () => {
    const save = vi.fn<FilesBackend['save']>().mockResolvedValueOnce({ kind: 'conflict', latest: file('x\ny', 'v2') }).mockResolvedValue({ kind: 'saved', version: 'v3' });
    const read = vi.fn<FilesBackend['read']>().mockResolvedValueOnce(file('a\r\nb')).mockResolvedValue(file('x\ny', 'v2'));
    const { result, write, send, sent } = await open(read, save);
    write('a\nmine');
    await send();
    await act(async () => { await result.current.reload(); });
    write('x\nmine');
    await send();
    expect(sent()).toBe('x\nmine');
  });

  it('takes the new file\'s kind after a refresh under an untouched text', async () => {
    const read = vi.fn<FilesBackend['read']>().mockResolvedValueOnce(file('a\r\nb')).mockResolvedValue(file('x\ny', 'v2'));
    const { result, write, send, sent } = await open(read);
    await act(async () => { expect(await result.current.refresh(() => true)).toBe(false); });
    expect(result.current.content).toBe('x\ny');
    write('x\nz');
    await send();
    expect(sent()).toBe('x\nz');
  });

  it('refreshes a CRLF file that was not written in, and not one that was', async () => {
    const read = vi.fn<FilesBackend['read']>().mockResolvedValueOnce(file('a\r\nb')).mockResolvedValue(file('c\r\nd', 'v2'));
    const { result, write } = await open(read);
    write('a\nB');
    await act(async () => { expect(await result.current.refresh(() => true)).toBe(true); });
    write('a\nb');
    await act(async () => { expect(await result.current.refresh(() => true)).toBe(false); });
    expect(result.current.content).toBe('c\nd');
  });

  it('can save a text put over the document that reads the same, with the endings of its base', async () => {
    const { result, send, sent } = await open(async () => file('a\nb'));
    act(() => result.current.writeOver(file('a\r\nb', 'v2'), 'a\r\nb'));
    expect(result.current.content).toBe('a\nb');
    expect(result.current.dirty).toBe(true);
    await send();
    expect(sent()).toBe('a\r\nb');
    expect(result.current.dirty).toBe(false);
  });

  describe('of a stored file', () => {
    beforeEach(() => vi.mocked(callApiWithStatusAt).mockReset());
    const answer = (status: number, body: object) => vi.mocked(callApiWithStatusAt).mockResolvedValueOnce({ status, body } as never);

    it('sends the file\'s kind, also when forced after a conflict', async () => {
      answer(200, { content: 'a\r\nb\r\n', language: 'text', etag: 'e1' });
      const backend = new StorageFilesBackend(1);
      const { result } = renderHook(() => useTextFileDocument(backend, 'note.bat'));
      await waitFor(() => expect(result.current.document).not.toBeNull());
      act(() => result.current.change('a\nB\n'));
      answer(409, { error: 'conflict', content: 'theirs\n', etag: 'e2' });
      await act(async () => { await result.current.save(); });
      answer(200, { etag: 'e3' });
      await act(async () => { await result.current.save(true); });
      const bodies = vi.mocked(callApiWithStatusAt).mock.calls.slice(1).map((call) => (call[2] as { body: { content: string } }).body.content);
      expect(bodies).toEqual(['a\r\nB\r\n', 'a\r\nB\r\n']);
    });
  });
});
