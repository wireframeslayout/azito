import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { AgentTransport } from './AgentTransport';
import { AgentUnreachableError } from './AgentUnreachableError';

function fetchFailure(code: string): TypeError {
  return new TypeError('fetch failed', { cause: { code } });
}

function jsonResponse(body: unknown, status = 200): Response {
  return new Response(JSON.stringify(body), { status, headers: { 'content-type': 'application/json' } });
}

describe('AgentTransport circuit breaker', () => {
  const fetchMock = vi.fn();

  beforeEach(() => {
    vi.useFakeTimers();
    fetchMock.mockReset();
    vi.stubGlobal('fetch', fetchMock);
  });
  afterEach(() => {
    vi.useRealTimers();
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
  });

  const make = () => new AgentTransport('10.0.0.1', 4021, 'tok', 'system', 'srv7', null);

  it.each([
    ['ECONNREFUSED', 'refused'],
    ['UND_ERR_CONNECT_TIMEOUT', 'timeout'],
    ['EHOSTUNREACH', 'unreachable'],
  ])('maps %s to AgentUnreachableError(%s)', async (code, reason) => {
    fetchMock.mockRejectedValueOnce(fetchFailure(code));
    const err = await make().exec('echo').catch((e: unknown) => e);
    expect(err).toBeInstanceOf(AgentUnreachableError);
    expect(err).toMatchObject({ serverName: 'srv7', reason });
  });

  it('keeps the diagnosis and unreachable contract through the breaker until recovery', async () => {
    const cause = Object.assign(new Error('connect EHOSTUNREACH 10.0.0.1:4021'), { code: 'EHOSTUNREACH', address: '10.0.0.1' });
    fetchMock.mockRejectedValueOnce(new TypeError('fetch failed', { cause }));
    const transport = new AgentTransport('10.0.0.1', 4021, 'tok', 'system', 'srv7', null, { platform: 'darwin', isLaunchd: true });
    const error = await transport.fetchHealth().catch((e: unknown) => e);
    expect(error).toBeInstanceOf(AgentUnreachableError);
    expect(error).toMatchObject({ reason: 'unreachable', code: 'macos_local_network_permission', detail: cause.message });
    expect(transport.isCircuitOpen()).toBe(true);
    await expect(transport.fetchHealth()).rejects.toMatchObject({ reason: 'circuit_open', code: 'macos_local_network_permission', detail: cause.message });
    await expect(transport.exec('a')).rejects.toBeInstanceOf(AgentUnreachableError);
    expect(fetchMock).toHaveBeenCalledTimes(1);
    vi.advanceTimersByTime(15_001);
    fetchMock.mockResolvedValueOnce(jsonResponse({ version: 'v' }));
    await expect(transport.fetchHealth()).resolves.toEqual({ version: 'v' });
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(transport.fetchHealth()).rejects.toMatchObject({ reason: 'refused' });
    await expect(transport.fetchHealth()).rejects.not.toHaveProperty('code');
  });

  it('maps a TimeoutError abort to reason timeout', async () => {
    fetchMock.mockRejectedValueOnce(new DOMException('timed out', 'TimeoutError'));
    await expect(make().exec('echo')).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('getJson returns the status and parsed body, sends the token, and shares the breaker', async () => {
    const t = make();
    fetchMock.mockResolvedValueOnce(jsonResponse({ error: 'session_not_found' }, 404));
    await expect(t.getJson('/api/transcripts/claude/sessions/x/meta')).resolves.toEqual({ status: 404, body: { error: 'session_not_found' } });
    const [url, init] = fetchMock.mock.calls[0];
    expect(String(url)).toBe('http://10.0.0.1:4021/api/transcripts/claude/sessions/x/meta');
    expect((init as RequestInit).headers).toMatchObject({ authorization: 'Bearer tok' });

    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.getJson('/api/transcripts/claude/sessions')).rejects.toBeInstanceOf(AgentUnreachableError);
    await expect(t.getJson('/api/transcripts/claude/sessions')).rejects.toMatchObject({ reason: 'circuit_open' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fails fast with circuit_open for 15s without calling fetch again', async () => {
    const t = make();
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.exec('a')).rejects.toBeInstanceOf(AgentUnreachableError);
    await expect(t.exec('b')).rejects.toMatchObject({ reason: 'circuit_open' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('probes /health in the background once the window expires and closes the breaker on success', async () => {
    const t = make();
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.exec('a')).rejects.toBeInstanceOf(AgentUnreachableError);

    vi.advanceTimersByTime(15_001);
    fetchMock.mockResolvedValueOnce(jsonResponse({ version: 'v' }));
    await expect(t.exec('b')).rejects.toMatchObject({ reason: 'circuit_open' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toBe('http://10.0.0.1:4021/health');
    await vi.advanceTimersByTimeAsync(0);

    fetchMock.mockResolvedValueOnce(jsonResponse({ stdout: 'ok', stderr: '', code: 0 }));
    await expect(t.exec('c')).resolves.toMatchObject({ stdout: 'ok' });
  });

  it('keeps the breaker open when the half-open probe fails', async () => {
    const t = make();
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.exec('a')).rejects.toBeInstanceOf(AgentUnreachableError);
    vi.advanceTimersByTime(15_001);
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.exec('b')).rejects.toMatchObject({ reason: 'circuit_open' });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.isCircuitOpen()).toBe(true);
  });

  it('derives the HTTP deadline from the per-call timeoutMs', async () => {
    const spy = vi.spyOn(AbortSignal, 'timeout');
    fetchMock.mockImplementation(async () => jsonResponse({ stdout: '', stderr: '', code: 0 }));
    const t = make();
    await t.exec('slow', 60_000);
    await t.exec('default');
    expect(spy).toHaveBeenNthCalledWith(1, 65_000);
    expect(spy).toHaveBeenNthCalledWith(2, 20_000);
  });

  it('does not open the breaker on a non-2xx agent response', async () => {
    const t = make();
    fetchMock.mockResolvedValueOnce(new Response('boom', { status: 500 }));
    await expect(t.exec('x')).rejects.toThrow('failed (500)');
    expect(t.isCircuitOpen()).toBe(false);
  });

  it('shares health results with the breaker', async () => {
    const t = make();
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.fetchHealth()).rejects.toBeInstanceOf(AgentUnreachableError);
    expect(t.isCircuitOpen()).toBe(true);
    await expect(t.fetchHealth()).rejects.toMatchObject({ reason: 'circuit_open' });
    expect(fetchMock).toHaveBeenCalledTimes(1);
  });

  it('shares one half-open /health probe between fetchHealth() and exec(), and fetchHealth() reports the recovery', async () => {
    const t = make();
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.exec('a')).rejects.toBeInstanceOf(AgentUnreachableError);
    vi.advanceTimersByTime(15_001);

    let release: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => { release = r; }));
    const h1 = t.fetchHealth();
    const h2 = t.fetchHealth();
    await expect(t.exec('b')).rejects.toMatchObject({ reason: 'circuit_open' });
    await expect(t.exec('c')).rejects.toMatchObject({ reason: 'circuit_open' });
    expect(fetchMock).toHaveBeenCalledTimes(2);
    expect(String(fetchMock.mock.calls[1][0])).toBe('http://10.0.0.1:4021/health');

    release(jsonResponse({ version: 'v' }));
    await expect(h1).resolves.toEqual({ version: 'v' });
    await expect(h2).resolves.toEqual({ version: 'v' });
    expect(t.isCircuitOpen()).toBe(false);
    expect(fetchMock).toHaveBeenCalledTimes(2);
  });

  it('fetchHealth() in half-open rethrows the probe failure and keeps the breaker open', async () => {
    const t = make();
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.exec('a')).rejects.toBeInstanceOf(AgentUnreachableError);
    vi.advanceTimersByTime(15_001);
    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.fetchHealth()).rejects.toMatchObject({ reason: 'refused' });
    expect(t.isCircuitOpen()).toBe(true);
  });

  it('A fails then B succeeds (started concurrently while closed): the newer success wins', async () => {
    const t = make();
    let failA: (e: unknown) => void = () => {};
    let okB: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((_, rej) => { failA = rej; }));
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => { okB = r; }));
    const a = t.exec('a').catch((e: unknown) => e);
    const b = t.exec('b');

    failA(fetchFailure('ECONNREFUSED'));
    expect(await a).toBeInstanceOf(AgentUnreachableError);
    expect(t.isCircuitOpen()).toBe(true);
    okB(jsonResponse({ stdout: 'ok', stderr: '', code: 0 }));
    await expect(b).resolves.toMatchObject({ stdout: 'ok' });
    expect(t.isCircuitOpen()).toBe(false);
  });

  it('B succeeds then the older A fails (concurrent while closed): the stale failure is ignored', async () => {
    const t = make();
    let failA: (e: unknown) => void = () => {};
    let okB: (r: Response) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((_, rej) => { failA = rej; }));
    fetchMock.mockImplementationOnce(() => new Promise<Response>((r) => { okB = r; }));
    const a = t.exec('a').catch((e: unknown) => e);
    const b = t.exec('b');

    okB(jsonResponse({ stdout: 'ok', stderr: '', code: 0 }));
    await expect(b).resolves.toMatchObject({ stdout: 'ok' });
    failA(fetchFailure('ECONNREFUSED'));
    expect(await a).toBeInstanceOf(AgentUnreachableError);
    expect(t.isCircuitOpen()).toBe(false);
  });

  it('ignores a stale failure from a request that started before the breaker was closed again', async () => {
    const t = make();
    let failStale: (e: unknown) => void = () => {};
    fetchMock.mockImplementationOnce(() => new Promise<Response>((_, rej) => { failStale = rej; }));
    const stale = t.exec('slow').catch((e: unknown) => e);

    fetchMock.mockRejectedValueOnce(fetchFailure('ECONNREFUSED'));
    await expect(t.exec('b')).rejects.toBeInstanceOf(AgentUnreachableError);
    vi.advanceTimersByTime(15_001);
    fetchMock.mockResolvedValueOnce(jsonResponse({ version: 'v' }));
    await expect(t.exec('c')).rejects.toMatchObject({ reason: 'circuit_open' });
    await vi.advanceTimersByTimeAsync(0);
    expect(t.isCircuitOpen()).toBe(false);

    failStale(fetchFailure('ECONNREFUSED'));
    expect(await stale).toBeInstanceOf(AgentUnreachableError);
    expect(t.isCircuitOpen()).toBe(false);
  });

  it('converts a network error while reading the response body into AgentUnreachableError', async () => {
    const t = make();
    const res = new Response('x', { status: 200 });
    vi.spyOn(res, 'text').mockRejectedValueOnce(new TypeError('terminated', { cause: { code: 'UND_ERR_SOCKET' } }));
    fetchMock.mockResolvedValueOnce(res);
    await expect(t.exec('x')).rejects.toBeInstanceOf(AgentUnreachableError);
    expect(t.isCircuitOpen()).toBe(true);
  });

  it('converts an abort while reading the body into reason timeout, for /health too', async () => {
    const t = make();
    const res = new Response('x', { status: 200 });
    vi.spyOn(res, 'text').mockRejectedValueOnce(new DOMException('aborted', 'AbortError'));
    fetchMock.mockResolvedValueOnce(res);
    await expect(t.fetchHealth()).rejects.toMatchObject({ reason: 'timeout' });
  });

  it('does not count a walk the caller gave up as an agent out of reach', async () => {
    fetchMock.mockImplementationOnce((_url: string, init: RequestInit) => new Promise((_resolve, reject) => {
      init.signal!.addEventListener('abort', () => reject(init.signal!.reason));
    }));
    const transport = new AgentTransport('10.0.0.1', 4021, 'tok', 'system', 'srv7', { platform: 'linux', arch: 'x64' });
    const caller = new AbortController();
    const walk = transport.files().walk('/p', { excludeNames: [], maxEntries: 1, timeBudgetMs: 1000, signal: caller.signal });
    caller.abort();
    await expect(walk).rejects.toBe(caller.signal.reason);
    expect(transport.isCircuitOpen()).toBe(false);
  });
});
