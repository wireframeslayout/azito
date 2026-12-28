// @vitest-environment jsdom
import { StrictMode, createElement } from 'react';
import { act, renderHook, waitFor } from '@testing-library/react';
import { beforeEach, describe, expect, it, vi } from 'vitest';
import { useInputCandidates, type InputCandidatesTarget } from './useInputCandidates';
import type { InputCandidate } from './suggestWords';

const { call } = vi.hoisted(() => ({ call: vi.fn() }));
vi.mock('../../api/contractClient', () => ({ callApiWithStatus: call }));

function deferred<T>() {
  let resolve!: (value: T) => void;
  let reject!: (reason?: unknown) => void;
  const promise = new Promise<T>((done, fail) => { resolve = done; reject = fail; });
  return { promise, resolve, reject };
}

const candidate = (name: string): InputCandidate => ({ trigger: '/', kind: 'command', name, insert: `/${name} ` });
const ready = (candidates: InputCandidate[]) => ({ status: 200, body: { candidates, state: 'ready' as const } });
const unavailable = (candidates: InputCandidate[]) => ({ status: 200, body: { candidates, state: 'unavailable' as const } });

beforeEach(() => vi.clearAllMocks());

describe('useInputCandidates', () => {
  it('is loading at first, then shows the answer', async () => {
    const answer = deferred<ReturnType<typeof ready>>();
    call.mockReturnValue(answer.promise);
    const { result } = renderHook(() => useInputCandidates({ sessionId: 5 }));
    expect(result.current.status).toBe('loading');
    expect(result.current.candidates).toEqual([]);
    expect(call).toHaveBeenCalledWith('GET /api/input-candidates', { query: { sessionId: '5' } }, { signal: expect.any(AbortSignal) });
    await act(async () => answer.resolve(ready([candidate('model')])));
    expect(result.current).toEqual({ status: 'ready', candidates: [candidate('model')], reload: expect.any(Function) });
  });

  it('keeps the definition candidates when the harness is unavailable', async () => {
    call.mockResolvedValue(unavailable([candidate('model')]));
    const { result } = renderHook(() => useInputCandidates({ windowId: 9 }));
    await waitFor(() => expect(result.current.status).toBe('unavailable'));
    expect(result.current.candidates).toEqual([candidate('model')]);
    expect(call).toHaveBeenCalledWith('GET /api/input-candidates', { query: { windowId: '9' } }, { signal: expect.any(AbortSignal) });
  });

  it('is ready and empty without a target, making no request', () => {
    const { result } = renderHook(() => useInputCandidates(undefined));
    expect(result.current).toEqual({ status: 'ready', candidates: [], reload: expect.any(Function) });
    expect(call).not.toHaveBeenCalled();
  });

  it('reloads with refresh=true and is loading meanwhile', async () => {
    call.mockResolvedValueOnce(ready([candidate('a')]));
    const second = deferred<ReturnType<typeof ready>>();
    call.mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useInputCandidates({ sessionId: 1 }));
    await waitFor(() => expect(result.current.status).toBe('ready'));
    act(() => result.current.reload());
    expect(result.current.status).toBe('loading');
    expect(call).toHaveBeenLastCalledWith('GET /api/input-candidates', { query: { sessionId: '1', refresh: 'true' } }, { signal: expect.any(AbortSignal) });
    await act(async () => second.resolve(ready([candidate('b')])));
    expect(result.current.candidates).toEqual([candidate('b')]);
  });

  it('answers unavailable and empty for an HTTP error or a thrown request', async () => {
    call.mockResolvedValueOnce({ status: 500, body: { error: 'x' } });
    const first = renderHook(() => useInputCandidates({ sessionId: 1 }));
    await waitFor(() => expect(first.result.current.status).toBe('unavailable'));
    expect(first.result.current.candidates).toEqual([]);
    first.unmount();

    call.mockRejectedValueOnce(new Error('network'));
    const second = renderHook(() => useInputCandidates({ sessionId: 2 }));
    await waitFor(() => expect(second.result.current.status).toBe('unavailable'));
    expect(second.result.current.candidates).toEqual([]);
  });

  it('ignores a late answer for the previous target', async () => {
    const old = deferred<ReturnType<typeof ready>>();
    const fresh = deferred<ReturnType<typeof ready>>();
    call.mockReturnValueOnce(old.promise).mockReturnValueOnce(fresh.promise);
    const { result, rerender } = renderHook(({ target }) => useInputCandidates(target), {
      initialProps: { target: { sessionId: 1 } as InputCandidatesTarget },
    });
    const firstSignal = call.mock.calls[0][2].signal as AbortSignal;
    rerender({ target: { sessionId: 2 } });
    expect(firstSignal.aborted).toBe(true);
    await act(async () => fresh.resolve(ready([candidate('new')])));
    await act(async () => old.resolve(ready([candidate('old')])));
    expect(result.current.candidates).toEqual([candidate('new')]);
  });

  it('fetches once under StrictMode and keeps the newer answer', async () => {
    const first = deferred<ReturnType<typeof ready>>();
    const second = deferred<ReturnType<typeof ready>>();
    call.mockReturnValueOnce(first.promise).mockReturnValueOnce(second.promise);
    const { result } = renderHook(() => useInputCandidates({ sessionId: 3 }), { wrapper: StrictMode });
    expect(call).toHaveBeenCalledTimes(2);
    await act(async () => second.resolve(ready([candidate('live')])));
    await act(async () => first.resolve(ready([candidate('aborted')])));
    expect(result.current).toEqual({ status: 'ready', candidates: [candidate('live')], reload: expect.any(Function) });
  });

  it('does not keep candidates between mounts', async () => {
    call.mockResolvedValue(ready([candidate('a')]));
    const first = renderHook(() => useInputCandidates({ sessionId: 4 }));
    await waitFor(() => expect(first.result.current.status).toBe('ready'));
    first.unmount();
    renderHook(() => useInputCandidates({ sessionId: 4 }));
    await waitFor(() => expect(call).toHaveBeenCalledTimes(2));
  });
});
