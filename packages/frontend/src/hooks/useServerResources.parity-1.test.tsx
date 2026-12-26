import { act, renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useServerResourceDetail } from './useServerResources';

const mocks = vi.hoisted(() => ({ api: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: vi.fn() }) }));
vi.mock('react-i18next', () => ({ useTranslation: () => ({ t: (key: string) => key }), initReactI18next: { type: '3rdParty', init() {} } }));

it('P0989: 窓ごとのメモリを5秒ごとに読み直し、窓を削除して空きを作る', async () => {
  vi.useFakeTimers();
  const detail = { windows: [{ target: 's:w', ref: 'r1', memBytes: 10 }] };
  mocks.api.mockImplementation(async (_path: string, o?: RequestInit) => (o?.method ? { ok: true } : detail));
  const view = renderHook(() => useServerResourceDetail('srv'));
  await act(async () => { await vi.advanceTimersByTimeAsync(0); });
  expect(view.result.current.detail).toEqual(detail);
  await act(async () => { await vi.advanceTimersByTimeAsync(5000); });
  expect(mocks.api.mock.calls).toEqual([['/servers/srv/resources?detail=1'], ['/servers/srv/resources?detail=1']]);
  mocks.api.mockClear();
  await act(async () => { await view.result.current.handleDeleteWindow(detail.windows[0] as never); });
  expect(mocks.api.mock.calls).toEqual([['/servers/srv/mux/windows/r1/kill', { method: 'POST' }], ['/servers/srv/resources?detail=1']]);
  vi.useRealTimers();
});
