import { expect, it, vi } from 'vitest';
import { uploadAndGetUrl } from './StoragePanel';

const mocks = vi.hoisted(() => ({ uploadFile: vi.fn() }));
vi.mock('../api/client', () => ({ api: vi.fn(), apiWithStatus: vi.fn(), uploadFile: mocks.uploadFile, fetchBlob: vi.fn() }));

it('P0388: 落としたファイルをストレージに置き、その URL を返す（失敗は null）', async () => {
  const file = new File(['x'], 'a b.png');
  mocks.uploadFile.mockResolvedValueOnce({ file: { key: 'project-3/a b.png' } });
  expect(await uploadAndGetUrl(3, file)).toBe(`${window.location.origin}/api/projects/3/storage/a%20b.png/raw`);
  expect(mocks.uploadFile).toHaveBeenCalledWith('/projects/3/storage/upload', file);
  mocks.uploadFile.mockResolvedValueOnce({ error: 'full' });
  expect(await uploadAndGetUrl(3, file)).toBeNull();
});
