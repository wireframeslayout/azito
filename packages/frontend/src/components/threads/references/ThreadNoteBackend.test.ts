// @vitest-environment node
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callApiWithStatus } from '../../../api/contractClient';
import { createThreadNoteBackend, NOTE_PATH } from './ThreadNoteBackend';

vi.mock('../../../api/contractClient', () => ({ callApiWithStatus: vi.fn() }));

const note = (version: number, body: string) => ({ body, version, updatedBy: { kind: 'operator' }, updatedAt: '2027-01-01T00:00:00.000Z' });
const answers = (...list: Array<{ status: number; body: unknown } | Error>) => {
  for (const answer of list) {
    vi.mocked(callApiWithStatus).mockImplementationOnce((() => (answer instanceof Error ? Promise.reject(answer) : Promise.resolve(answer))) as never);
  }
};
const sent = () => vi.mocked(callApiWithStatus).mock.calls.map((call) => (call[1] as { body?: unknown }).body);
const changed = (version: number, body: string) => ({ status: 409, body: { error: 'note_changed', code: 'note_changed', note: note(version, body) } });

const refused = vi.fn();
const backend = () => createThreadNoteBackend(612, (code) => `said:${code}`, refused);

beforeEach(() => { vi.mocked(callApiWithStatus).mockReset(); refused.mockReset(); });

describe('the note of a thread as a document', () => {
  it('reads a note never written as empty, at version 0', async () => {
    answers({ status: 200, body: { body: '', version: 0, updatedBy: null, updatedAt: null } });
    await expect(backend().read(NOTE_PATH)).resolves.toEqual({ kind: 'text', content: '', language: 'markdown', version: '0' });
  });

  it('reads a note with LF, so that it is written with LF', async () => {
    answers({ status: 200, body: note(3, 'a\r\nb') });
    await expect(backend().read(NOTE_PATH)).resolves.toMatchObject({ content: 'a\nb' });
  });

  it('saves against the version it read', async () => {
    answers({ status: 200, body: note(3, 'mine') });
    await expect(backend().save(NOTE_PATH, 'mine', '2', false)).resolves.toEqual({ kind: 'saved', version: '3' });
    expect(sent()).toEqual([{ body: 'mine', baseVersion: 2 }]);
  });

  it('forces over the version the conflict showed, and shows a further change as a conflict again', async () => {
    const note_ = backend();
    answers(changed(5, 'theirs'), changed(6, 'theirs again'), { status: 200, body: note(7, 'mine') });
    await expect(note_.save(NOTE_PATH, 'mine', '2', false)).resolves.toMatchObject({ kind: 'conflict', latest: { content: 'theirs', version: '5' } });
    await expect(note_.save(NOTE_PATH, 'mine', '2', true)).resolves.toMatchObject({ kind: 'conflict', latest: { version: '6' } });
    await expect(note_.save(NOTE_PATH, 'mine', '2', true)).resolves.toEqual({ kind: 'saved', version: '7' });
    expect(sent()).toEqual([{ body: 'mine', baseVersion: 2 }, { body: 'mine', baseVersion: 5 }, { body: 'mine', baseVersion: 6 }]);
  });

  it('sends nothing for a forced save of which no conflict was shown', async () => {
    await expect(backend().save(NOTE_PATH, 'mine', '2', true)).rejects.toThrow();
    expect(callApiWithStatus).not.toHaveBeenCalled();
  });

  it.each([
    [{ status: 409, body: { error: 'thread_archived', code: 'thread_archived' } }, 'thread_archived'],
    [{ status: 404, body: { error: 'thread_not_found', code: 'thread_not_found' } }, 'thread_not_found'],
    [{ status: 400, body: { error: 'invalid_note', code: 'invalid_note' } }, 'invalid_note'],
    [{ status: 400, body: { error: 'Invalid request' } }, 'invalid_note'],
    [{ status: 500, body: {} }, 'unknown'],
    [new TypeError('fetch failed'), 'network'],
  ])('says why a save was refused (%#)', async (answer, code) => {
    answers(answer);
    await expect(backend().save(NOTE_PATH, 'x', '1', false)).rejects.toThrow(`said:${code}`);
    expect(refused).toHaveBeenCalledWith(code);
    expect(callApiWithStatus).toHaveBeenCalledTimes(1);
  });
});
