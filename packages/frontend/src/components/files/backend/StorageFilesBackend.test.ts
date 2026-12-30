import { beforeEach, describe, expect, it, vi } from 'vitest';
import { callApiWithStatusAt } from '../../../api/contractClient';
import { StorageFilesBackend } from './StorageFilesBackend';

vi.mock('../../../api/contractClient', () => ({ callApiWithStatusAt: vi.fn(), contractPathAt: (_key: string, path: string) => path }));
vi.mock('../../../api/client', () => ({ fetchBlob: vi.fn(), uploadFile: vi.fn() }));

const answers = (...list: { status: number; body: object }[]) => {
  for (const answer of list) vi.mocked(callApiWithStatusAt).mockResolvedValueOnce(answer as never);
};
const conflict = { status: 409, body: { error: 'conflict', latest: null } };
const missing = { status: 404, body: { error: 'File not found', code: 'not_found' } };
const backend = new StorageFilesBackend(1);

beforeEach(() => vi.mocked(callApiWithStatusAt).mockReset());

describe('saving a stored file that is not there any more', () => {
  it('tells a conflict with nothing to read as a file that is gone', async () => {
    answers(conflict, missing);
    expect(await backend.save('a.md', 'x', 'v1', false)).toEqual({ kind: 'conflict', latest: null, gone: 'lost' });
  });

  it('tells the same of a file deleted before an overwrite', async () => {
    answers(missing);
    expect(await backend.save('a.md', 'x', 'v1', true)).toEqual({ kind: 'conflict', latest: null, gone: 'lost' });
  });

  it('reads the latest once more when the answer had none', async () => {
    answers(conflict, { status: 200, body: { content: 'theirs', language: 'text', etag: 'v2' } });
    expect(await backend.save('a.md', 'x', 'v1', false)).toEqual({ kind: 'conflict', latest: { kind: 'text', content: 'theirs', language: 'text', version: 'v2' } });
  });

  it('does not call a file gone when it only could not be read', async () => {
    answers(conflict, { status: 502, body: { error: 'storage unreachable' } });
    expect(await backend.save('a.md', 'x', 'v1', false)).toEqual({ kind: 'conflict', latest: null });
  });

  it('says so of bytes too', async () => {
    answers({ status: 409, body: { error: 'File not found', code: 'conflict' } }, missing);
    expect(await backend.saveBinary('a.csv', new Uint8Array([1]), 'v1', false)).toEqual({ kind: 'conflict', gone: 'lost' });
    answers(missing);
    expect(await backend.saveBinary('a.csv', new Uint8Array([1]), 'v1', true)).toEqual({ kind: 'conflict', gone: 'lost' });
  });
});
