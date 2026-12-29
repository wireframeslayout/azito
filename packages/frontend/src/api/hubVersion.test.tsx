import { act, cleanup, render, screen } from '@testing-library/react';
import userEvent from '@testing-library/user-event';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { HUB_VERSION_HEADER } from '@azito/shared';
import '../i18n';

const answer = (body: unknown, version: string | null, status = 200) => new Response(JSON.stringify(body), {
  status, headers: version === null ? {} : { [HUB_VERSION_HEADER]: version },
});

/** What the hub says of itself, and what it answers to anything else. */
let health: { header: string | null; version: string };
let other: () => Response;
const fetchMock = vi.fn(async (url: string, _init?: RequestInit) =>
  (url === '/api/health' ? answer({ version: health.version }, health.header) : other()));

async function load() {
  vi.resetModules();
  const client = await import('./client');
  const store = await import('./hubVersion');
  return { ...client, ...store };
}

/** The first answer of the page sets the version the screen is of. */
async function loadedAt(version: string) {
  other = () => answer([], version);
  const loaded = await load();
  await loaded.api('/tasks');
  return loaded;
}

function rollBackTo(version: string | null, body: unknown = [{ id: 1 }]) {
  health = { header: version, version: version ?? 'v0.14.0-rc.6' };
  other = () => answer(body, version);
}

const settled = async (promise: Promise<unknown>) => {
  const pending = Symbol('pending');
  return Promise.race([promise, new Promise((resolve) => setTimeout(() => resolve(pending), 20))]).then((value) => value !== pending);
};

beforeEach(() => {
  localStorage.clear();
  vi.stubGlobal('fetch', fetchMock);
  fetchMock.mockClear();
  health = { header: 'v0.15.0-rc.1', version: 'v0.15.0-rc.1' };
});

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe('a hub rolled back under an open screen', () => {
  it.each([['an older version', 'v0.14.0-rc.6'], ['no version header', null]])('keeps the body of %s from the caller', async (_name, version) => {
    const { api, getHubVersionState } = await loadedAt('v0.15.0-rc.1');
    rollBackTo(version);
    expect(await settled(api('/sessions'))).toBe(false);
    expect(getHubVersionState()).toMatchObject({ change: 'rolled_back', dialogOpen: true });
  });

  it('refuses a save or send without sending it, and says so again', async () => {
    const { api, apiWithStatus, uploadFile, postFormWithProgress, getHubVersionState, closeHubVersionDialog, HubRolledBackError } = await loadedAt('v0.15.0-rc.1');
    rollBackTo(null);
    void api('/sessions');
    await vi.waitFor(() => expect(getHubVersionState().change).toBe('rolled_back'));
    closeHubVersionDialog();
    fetchMock.mockClear();

    await expect(api('/files', { method: 'PUT', body: '{}' })).rejects.toBeInstanceOf(HubRolledBackError);
    expect(getHubVersionState().dialogOpen).toBe(true);
    await expect(apiWithStatus('/sessions/1/messages', { method: 'POST' })).rejects.toBeInstanceOf(HubRolledBackError);
    await expect(uploadFile('/upload', new File(['a'], 'a'))).rejects.toBeInstanceOf(HubRolledBackError);
    await expect(postFormWithProgress('/upload', new FormData(), { onProgress: () => {}, signal: new AbortController().signal }))
      .rejects.toBeInstanceOf(HubRolledBackError);
    expect(fetchMock.mock.calls.filter(([url]) => url !== '/api/health')).toEqual([]);

    // What the screen posts by itself neither fails nor opens the closed notice again.
    closeHubVersionDialog();
    await expect(apiWithStatus('/ws-ticket', { method: 'POST' })).rejects.toBeInstanceOf(HubRolledBackError);
    await expect(api('/browser/keepalive', { method: 'POST' })).rejects.toBeInstanceOf(HubRolledBackError);
    expect(getHubVersionState().dialogOpen).toBe(false);
  });

  it('rejects the save whose own answer shows the rollback', async () => {
    const { api, HubRolledBackError } = await loadedAt('v0.15.0-rc.1');
    rollBackTo(null);
    await expect(api('/files', { method: 'PUT', body: '{}' })).rejects.toBeInstanceOf(HubRolledBackError);
  });

  it('does not judge by one stale answer when the hub itself is unchanged', async () => {
    const { api, getHubVersionState } = await loadedAt('v0.15.0-rc.1');
    other = () => answer(['stale'], 'v0.14.0-rc.6');
    await expect(api('/sessions')).resolves.toEqual(['stale']);
    other = () => answer(['bare'], null);
    await expect(api('/sessions')).resolves.toEqual(['bare']);
    expect(getHubVersionState().change).toBe('none');
  });

  it('counts it when the hub itself answers yet another older version', async () => {
    const { api, getHubVersionState } = await loadedAt('v0.15.0-rc.1');
    health = { header: null, version: 'v0.14.0-rc.6' };
    other = () => answer([], 'v0.15.0-rc.0');
    expect(await settled(api('/sessions'))).toBe(false);
    expect(getHubVersionState().change).toBe('rolled_back');
  });

  it('does not judge a failed answer, the health check or the update progress', async () => {
    const { api, getHubVersionState } = await loadedAt('v0.15.0-rc.1');
    rollBackTo(null);
    other = () => answer({ error: 'bad gateway' }, null, 502);
    await api('/sessions');
    other = () => answer({ state: null }, null);
    await expect(api('/system/update/progress')).resolves.toEqual({ state: null });
    await expect(api('/health')).resolves.toEqual({ version: 'v0.14.0-rc.6' });
    expect(getHubVersionState().change).toBe('none');
  });
});

describe('a rolled-back hub that comes back', () => {
  async function rolledBack() {
    const loaded = await loadedAt('v0.15.0-rc.1');
    rollBackTo(null);
    const waiting = loaded.api('/sessions');
    await vi.waitFor(() => expect(loaded.getHubVersionState().change).toBe('rolled_back'));
    return { ...loaded, waiting };
  }
  const comeBack = (version = 'v0.15.0-rc.1') => {
    health = { header: version, version };
    other = () => answer(['back'], version);
  };

  it('is noticed when a save is pressed, which is then sent once, and answers the waiting reads', async () => {
    const { api, waiting, getHubVersionState } = await rolledBack();
    comeBack();
    fetchMock.mockClear();
    await expect(api('/files', { method: 'PUT', body: '{}' })).resolves.toEqual(['back']);
    await expect(waiting).resolves.toEqual(['back']);
    expect(getHubVersionState()).toMatchObject({ change: 'none', dialogOpen: false });
    expect(fetchMock.mock.calls.map(([url]) => url).filter((url) => url !== '/api/health').sort()).toEqual(['/api/files', '/api/sessions']);
  });

  it('is noticed by itself every 30 seconds; reads made meanwhile are asked once', async () => {
    vi.useFakeTimers({ toFake: ['setInterval', 'clearInterval'] });
    try {
      const { api, waiting, getHubVersionState, RECHECK_MS } = await rolledBack();
      const polls = [api('/tasks'), api('/tasks')];
      fetchMock.mockClear();
      await vi.advanceTimersByTimeAsync(RECHECK_MS);
      expect(getHubVersionState().change).toBe('rolled_back');
      comeBack('v0.15.0-rc.2');
      await vi.advanceTimersByTimeAsync(RECHECK_MS);
      await expect(Promise.all([waiting, ...polls])).resolves.toEqual([['back'], ['back'], ['back']]);
      expect(getHubVersionState().change).toBe('newer');
      expect(fetchMock.mock.calls.filter(([url]) => url === '/api/tasks')).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });

  it('gives up a waiting read when its caller does', async () => {
    const { api } = await rolledBack();
    const request = new AbortController();
    const read = api('/tasks', { signal: request.signal });
    request.abort();
    await expect(read).rejects.toBe(request.signal.reason);
  });
});

describe('a hub whose header is dropped, or whose version cannot be compared', () => {
  it('is not taken for an older one when /api/health says the version of the screen', async () => {
    const { api, getHubVersionState } = await loadedAt('dev');
    health = { header: null, version: 'dev' };
    other = () => answer(['bare'], null);
    await expect(api('/sessions')).resolves.toEqual(['bare']);
    expect(getHubVersionState().change).toBe('none');
  });

  it('only says so for a version that cannot be compared', async () => {
    const { api, getHubVersionState } = await loadedAt('v0.15.0-rc.1');
    health = { header: null, version: 'dev' };
    other = () => answer(['bare'], null);
    await expect(api('/sessions')).resolves.toEqual(['bare']);
    expect(getHubVersionState().change).toBe('newer');
  });
});

describe('a hub updated under an open screen', () => {
  it.each(['v0.15.0-rc.2', 'v0.15.0', 'dev'])('keeps serving the screen after %s', async (version) => {
    const { api, getHubVersionState } = await loadedAt('v0.15.0-rc.1');
    other = () => answer(['new'], version);
    await expect(api('/sessions')).resolves.toEqual(['new']);
    await expect(api('/files', { method: 'PUT', body: '{}' })).resolves.toEqual(['new']);
    expect(getHubVersionState()).toMatchObject({ change: 'newer', dialogOpen: false });
  });
});

describe('back to the version of the screen after an update', () => {
  it('takes the notice of a newer version away', async () => {
    const { api, getHubVersionState } = await loadedAt('v0.15.0-rc.1');
    other = () => answer([], 'v0.15.0-rc.2');
    await api('/sessions');
    other = () => answer([], 'v0.15.0-rc.1');
    await api('/sessions');
    expect(getHubVersionState().change).toBe('none');
  });
});

describe('HubVersionNotice', () => {
  it('can be closed to a band when rolled back, and a newer version is only a band that closes', async () => {
    const user = userEvent.setup();
    let loaded = await loadedAt('v0.15.0-rc.1');
    // Imported after the reset, so that the notice and its provider are of the same modules as the client.
    const notice = async () => {
      const { HubVersionNotice } = await import('../components/system/HubVersionNotice');
      const { HotkeyProvider } = await import('../hooks/useHotkeys');
      return <HotkeyProvider><HubVersionNotice /></HotkeyProvider>;
    };
    const view = render(await notice());
    other = () => answer([], 'v0.15.0-rc.2');
    await act(() => loaded.api('/sessions'));
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/new version|新しい版/i);
    await user.click(screen.getByRole('button', { name: /close|閉じる/i }));
    expect(screen.queryByRole('status')).toBeNull();
    view.unmount();

    loaded = await loadedAt('v0.15.0-rc.1');
    render(await notice());
    rollBackTo(null);
    await act(async () => { void loaded.api('/sessions'); });
    await screen.findByRole('dialog');
    expect(document.activeElement?.textContent).toMatch(/close|閉じる/i);
    await user.click(document.activeElement as HTMLElement);
    expect(screen.queryByRole('dialog')).toBeNull();
    expect(screen.getByRole('status').textContent).toMatch(/earlier version|前の版/i);
    expect(screen.getByRole('button', { name: /reload|読み込み直す/i })).not.toBeNull();

    act(() => loaded.setHubUpdating(true));
    expect(screen.queryByRole('status')).toBeNull();
  });
});
