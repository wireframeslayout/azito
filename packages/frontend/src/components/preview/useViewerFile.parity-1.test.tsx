import { act, renderHook } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useServerViewerFile, useStorageViewerFile } from './useViewerFile';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn(), copy: vi.fn(async () => {}) }));
vi.mock('../../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn(), fetchBlob: vi.fn(), uploadFile: vi.fn() }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t, i18n: { language: 'en' } }) };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('../../hooks/useServerPath', () => ({ useServerPath: () => null }));
vi.mock('../files/useFileDownload', () => ({ useFileDownload: () => vi.fn() }));
vi.mock('../storage/storageFiles', async (importOriginal) => ({ ...await importOriginal<typeof import('../storage/storageFiles')>(), copyText: mocks.copy }));

const hrefs: string[] = [];
beforeEach(() => {
  vi.clearAllMocks();
  hrefs.length = 0;
  vi.stubGlobal('location', { origin: 'http://hub', set href(value: string) { hrefs.push(value); } });
});

const server = () => renderHook(() => useServerViewerFile({} as never, 'srv', '/w/dir/a.ts')).result.current.menuItems;
const pick = async (items: ReturnType<typeof server>, label: string) => { await act(async () => { items.find((i) => i.label === label)!.onClick(); }); };

describe('ファイルの「⋯」', () => {
  it('P0428: サーバーのファイルのパスをコピーする', async () => {
    await pick(server(), 'explorer.copyPath');
    expect(mocks.copy).toHaveBeenCalledWith('/w/dir/a.ts');
    expect(mocks.toast).toHaveBeenCalledWith('explorer.pathCopied');
  });

  it.each([['explorer.openInVsCode', 'vscode'], ['explorer.openInZed', 'zed']])('P0429 P0430: エディタで開くとハブの返す URI を開く（%s）', async (label, editor) => {
    mocks.api.mockResolvedValue({ uri: `${editor}://x` });
    await pick(server(), label);
    expect(mocks.api).toHaveBeenCalledWith(`/servers/srv/editor-uri?path=${encodeURIComponent('/w/dir/a.ts')}&editor=${editor}`);
    expect(hrefs).toEqual([`${editor}://x`]);
  });

  it('P0431: ストレージのファイルの API の URL をコピーする', async () => {
    const view = renderHook(() => useStorageViewerFile({} as never, 3, 'docs/a.md', 'a.md'));
    await pick(view.result.current.menuItems, 'viewer.copyUrl');
    expect(mocks.copy).toHaveBeenCalledWith(expect.stringMatching(/^http:\/\/hub\/api\/projects\/3\/storage\/.*a\.md/));
    expect(mocks.toast).toHaveBeenCalledWith('preview.copiedUrl');
  });
});
