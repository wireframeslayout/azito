import { act, renderHook } from '@testing-library/react';
import { beforeEach, expect, it, vi } from 'vitest';
import { useSplitPane } from './useSplitPane';

const mocks = vi.hoisted(() => ({ api: vi.fn(), toast: vi.fn() }));
vi.mock('../api/client', () => ({ api: mocks.api }));
vi.mock('./useToast', () => ({ useToast: () => ({ showToast: mocks.toast }) }));
vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string, options?: { error?: string }) => (options?.error ? `${key} ${options.error}` : key);
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});

beforeEach(() => vi.clearAllMocks());

it.each<[string, [string, string, 'h', number?, string?]]>([
  ['windowId', ['local', 's:0.1', 'h', 7]],
  ['ref', ['local', 's:0.1', 'h', undefined, 'ref']],
  ['target', ['local', 's:0.1', 'h']],
])('does not claim a split the hub refused (by %s)', async (_name, args) => {
  mocks.api.mockResolvedValue({ error: 'refused by the hub' });
  const view = renderHook(() => useSplitPane());
  await act(async () => { await view.result.current(...args); });
  expect(mocks.toast.mock.calls).toEqual([['workspace:pane.splitFailed refused by the hub']]);
});

it('says the pane was split when it was', async () => {
  mocks.api.mockResolvedValue({ ok: true });
  const view = renderHook(() => useSplitPane());
  await act(async () => { await view.result.current('local', 's:0.1', 'h', 7); });
  expect(mocks.toast.mock.calls).toEqual([['workspace:pane.splitSuccessH']]);
});
