// @vitest-environment jsdom
import { act, renderHook } from '@testing-library/react';
import { afterEach, expect, it, vi } from 'vitest';
import { useSessionControls } from './useSessionControls';

vi.mock('react-i18next', async (importOriginal) => {
  const t = (key: string) => key;
  return { ...await importOriginal<typeof import('react-i18next')>(), useTranslation: () => ({ t }) };
});
const { confirm, showToast } = vi.hoisted(() => ({ confirm: vi.fn(), showToast: vi.fn() }));
vi.mock('../../hooks/useConfirm', () => ({ useConfirm: () => confirm }));
vi.mock('../../hooks/useToast', () => ({ useToast: () => ({ showToast }) }));
afterEach(() => vi.unstubAllGlobals());

it('continues a cut-off message after the person has checked the earlier processes, under the same ID', async () => {
  const launches = [{ generation: 2, instance: 1 }];
  const calls: { url: string; body: unknown }[] = [];
  let confirmed = false;
  vi.stubGlobal('fetch', vi.fn(async (url: string, options: RequestInit) => {
    calls.push({ url, body: JSON.parse(options.body as string) });
    if (url.endsWith('/confirm-stopped')) { confirmed = true; return new Response('{"confirmed":true}', { status: 200 }); }
    return confirmed
      ? new Response('{"turn":null}', { status: 200 })
      : new Response(JSON.stringify({ error: 'x', code: 'unconfirmed_processes', launches }), { status: 409 });
  }));
  confirm.mockResolvedValue(true);
  const view = renderHook(() => useSessionControls(7, () => {}));
  await act(async () => { await view.result.current.resolve(4, 'continue'); });
  expect(calls.map((c) => c.url)).toEqual(['/api/sessions/7/turns/4/resolve', '/api/sessions/7/confirm-stopped', '/api/sessions/7/turns/4/resolve']);
  expect(calls[1].body).toEqual({ launches });
  expect(calls[2].body).toEqual(calls[0].body);
  expect(showToast).not.toHaveBeenCalled();
});

it.each([[true, 2], [false, 1]])('asks when the hub finds schedules the screen did not know of (agreed: %s)', async (agreed, requests) => {
  const calls: unknown[] = [];
  vi.stubGlobal('fetch', vi.fn(async (_url: string, options: RequestInit) => {
    calls.push(options.body ? JSON.parse(options.body as string) : null);
    return calls.length === 1
      ? new Response(JSON.stringify({ error: 'x', code: 'schedules_active', schedules: ['look'] }), { status: 409 })
      : new Response('{"archived":true}', { status: 200 });
  }));
  const agree = vi.fn(async () => agreed);
  const view = renderHook(() => useSessionControls(7, () => {}));
  await act(async () => { await view.result.current.archive(false, agree); });
  expect(agree).toHaveBeenCalledWith(['look']);
  expect(calls).toEqual([null, { endSchedules: true }].slice(0, requests));
  expect(showToast).not.toHaveBeenCalled();
});
