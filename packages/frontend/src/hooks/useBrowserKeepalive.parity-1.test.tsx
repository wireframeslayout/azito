import { renderHook } from '@testing-library/react';
import { expect, it, vi } from 'vitest';
import { useBrowserKeepalive } from './useBrowserKeepalive';

const mocks = vi.hoisted(() => ({ api: vi.fn(async () => ({})) }));
vi.mock('../api/client', () => ({ api: mocks.api, apiWithStatus: vi.fn() }));

it('P0601: 開いている間は60秒ごとに keepalive を送り、閉じると止める', () => {
  vi.useFakeTimers();
  const groups = [{ serverName: 'srv', pageId: 'g1' }, { serverName: 'srv', pageId: 'g2' }];
  const view = renderHook(() => useBrowserKeepalive(groups));
  vi.advanceTimersByTime(60000);
  expect(mocks.api.mock.calls).toEqual(Array(2).fill(['/browser/keepalive', { method: 'POST', body: JSON.stringify({ server: 'srv', groups: ['g1', 'g2'] }) }]));
  view.unmount();
  vi.advanceTimersByTime(120000);
  expect(mocks.api).toHaveBeenCalledTimes(2);
  vi.useRealTimers();
});
