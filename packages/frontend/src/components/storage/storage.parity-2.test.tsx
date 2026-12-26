import { act, fireEvent, render, renderHook, screen } from '@testing-library/react';
import { MemoryRouter } from 'react-router-dom';
import { afterEach, expect, it, vi } from 'vitest';
import { StorageOnboarding } from './StorageOnboarding';
import { useStorageOperations } from './useStorageOperations';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => vi.fn() }));
afterEach(() => { vi.unstubAllGlobals(); vi.restoreAllMocks(); });

it('P0464: 配布版の管理ストレージは 1 クリックで PUT し、設定済みを知らせる', async () => {
  const fetch = vi.fn(async (_url: string, _init?: RequestInit) => new Response(JSON.stringify({ ok: true })));
  vi.stubGlobal('fetch', fetch);
  const onConfigured = vi.fn();
  window.matchMedia = ((query: string) => ({ matches: false, media: query, addEventListener: vi.fn(), removeEventListener: vi.fn() })) as unknown as typeof window.matchMedia;
  const onboarding = { source: 'distribution', heading: 'h', body: 'b', dismissible: true, options: [{ id: 'm', kind: 'managed', title: 'Managed storage', description: 'd', defaults: { endpoint: 'https://s3.invalid', bucket: 'azito' } }] };
  render(<MemoryRouter><StorageOnboarding onboarding={onboarding as never} onConfigured={onConfigured} onLater={vi.fn()} /></MemoryRouter>);
  await act(async () => { fireEvent.click(screen.getByText('Managed storage')); });
  expect(fetch.mock.calls[0][0]).toBe('/api/storage/settings');
  expect(fetch.mock.calls[0][1]).toMatchObject({ method: 'PUT', body: JSON.stringify({ endpoint: 'https://s3.invalid', bucket: 'azito' }) });
  expect(onConfigured).toHaveBeenCalled();
});

it('P0516: 選んだ複数のファイルを順に端末へダウンロードする', async () => {
  const order: string[] = [];
  vi.stubGlobal('fetch', vi.fn(async (url: string) => { order.push(`get ${url}`); return new Response('x'); }));
  URL.createObjectURL = vi.fn(() => 'blob:x');
  URL.revokeObjectURL = vi.fn();
  vi.spyOn(HTMLAnchorElement.prototype, 'click').mockImplementation(function (this: HTMLAnchorElement) { order.push(`save ${this.download}`); });
  const { result } = renderHook(() => useStorageOperations({ projectId: 2, backend: {} as never, runExclusive: (async (run: () => unknown) => run()) as never, reload: vi.fn(), onDone: vi.fn() }));
  await act(async () => { await result.current.download([{ name: 'a.txt', path: 'd/a.txt', type: 'file' }, { name: 'b.txt', path: 'b.txt', type: 'file' }] as never); });
  expect(order).toEqual(['get /api/projects/2/storage/d%2Fa.txt/raw', 'save a.txt', 'get /api/projects/2/storage/b.txt/raw', 'save b.txt']);
});
