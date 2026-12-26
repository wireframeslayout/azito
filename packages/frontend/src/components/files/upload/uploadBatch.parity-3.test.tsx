import { hostPathFor } from '@azito/shared';
import { beforeEach, expect, it, vi } from 'vitest';
import { runUploadBatch, type BatchScreen } from './uploadBatch';
import { checkUpload, sendUpload, UploadRefused } from './uploadApi';

vi.mock('./uploadApi', async (original) => ({ ...(await original<typeof import('./uploadApi')>()), checkUpload: vi.fn(), sendUpload: vi.fn(), createUploadFolder: vi.fn() }));

const origin = { serverName: 'a', projectId: 1, rootPath: '/w', destination: '/w', pathApi: hostPathFor('linux') };
const item = (name: string, size = 1) => ({ type: 'file' as const, path: name, file: new File(['x'.repeat(size)], name) });
const screen = (): BatchScreen => ({
  signal: new AbortController().signal, ask: vi.fn(), start: vi.fn(), progress: vi.fn(), row: vi.fn(), arrived: vi.fn(),
  changed: vi.fn(async () => {}), open: vi.fn(async () => {}),
});

beforeEach(() => {
  vi.mocked(checkUpload).mockReset().mockResolvedValue({ maxFileSize: 10, conflicts: [], rejected: [] });
  vi.mocked(sendUpload).mockReset();
});

it('P0386: 上限を超えるファイルは送らず、上限の値を理由にする', async () => {
  vi.mocked(sendUpload).mockResolvedValue({ name: 'small' });
  const failures = await runUploadBatch(origin, [item('big', 11), item('small', 10)], screen());
  expect(vi.mocked(sendUpload).mock.calls.map(([, what]) => what.path)).toEqual(['small']);
  expect(failures!.map((f) => [f.item.path, f.reason])).toEqual([['big', { code: 'too_large', limit: 10 }]]);
});

it('P0386: サーバー側で全体が失敗したら残りは送らない', async () => {
  vi.mocked(sendUpload).mockRejectedValue(new UploadRefused('unreachable', 'the server cannot take it'));
  const failures = await runUploadBatch(origin, [item('a'), item('b'), item('c')], screen());
  expect(sendUpload).toHaveBeenCalledTimes(1);
  expect(failures!.map((f) => f.item.path)).toEqual(['a', 'b', 'c']);
});
