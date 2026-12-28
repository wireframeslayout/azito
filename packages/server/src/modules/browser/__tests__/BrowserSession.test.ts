import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { EventEmitter } from 'node:events';
import { BrowserSessionManager } from '../BrowserSessionManager';

vi.mock('../BrowserSession', () => {
  class MockBrowserSession {
    running = false;
    _clientCount = 0;
    emitter = new EventEmitter();
    tabsByGroup = new Map<string, { tabId: string; url: string | null }[]>();
    pagesByKey = new Map<string, { lastUrl: string | null; dispatchInput: ReturnType<typeof vi.fn> }>();

    get totalClientCount() { return this._clientCount; }

    start = vi.fn(async () => { this.running = true; });
    stop = vi.fn(async () => { this.running = false; });
    pages = vi.fn(() => []);
    keepaliveGroup = vi.fn();
    closeGroup = vi.fn(async (groupId: string) => {
      this.tabsByGroup.delete(groupId);
      this.emitter.emit('group-tabs-changed', groupId);
    });
    onGroupTabsChanged = vi.fn((listener: (groupId: string) => void) => {
      this.emitter.on('group-tabs-changed', listener);
      return () => { this.emitter.off('group-tabs-changed', listener); };
    });
    listGroupTabs = vi.fn((groupId: string) => this.tabsByGroup.get(groupId) ?? []);
    getPage = vi.fn((groupId: string, tabId: string) => this.pagesByKey.get(`${groupId}/${tabId}`));
    closePage = vi.fn(async (groupId: string, tabId: string) => {
      const key = `${groupId}/${tabId}`;
      this.pagesByKey.delete(key);
      const existing = this.tabsByGroup.get(groupId) ?? [];
      const next = existing.filter((t) => t.tabId !== tabId);
      if (next.length !== existing.length) {
        this.tabsByGroup.set(groupId, next);
        this.emitter.emit('group-tabs-changed', groupId);
      }
    });
    getOrCreatePage = vi.fn(async (groupId: string, tabId: string) => {
      const key = `${groupId}/${tabId}`;
      let page = this.pagesByKey.get(key);
      if (!page) {
        const created: { lastUrl: string | null; dispatchInput: ReturnType<typeof vi.fn> } = {
          lastUrl: null,
          dispatchInput: vi.fn(async (input: { type?: string; url?: string }) => {
            if (input?.type === 'navigate' && typeof input.url === 'string') created.lastUrl = input.url;
          }),
        };
        page = created;
        this.pagesByKey.set(key, page);
      }
      const existing = this.tabsByGroup.get(groupId) ?? [];
      if (!existing.some((t) => t.tabId === tabId)) {
        this.tabsByGroup.set(groupId, [...existing, { tabId, url: null }]);
        this.emitter.emit('group-tabs-changed', groupId);
      }
      return page;
    });

    // Test helper: simulates a page's URL becoming known (e.g. after
    // navigation), the way the real BrowserSession broadcasts on page.onUrl.
    setTabUrl(groupId: string, tabId: string, url: string) {
      const tabs = this.tabsByGroup.get(groupId) ?? [];
      this.tabsByGroup.set(groupId, tabs.map((t) => t.tabId === tabId ? { ...t, url } : t));
      this.emitter.emit('group-tabs-changed', groupId);
    }

    constructor(_opts: unknown) {}
  }
  return { BrowserSession: MockBrowserSession };
});

// The manager's public API is typed against the real BrowserSession, which
// has no `.mock` on its methods — cast through this helper to reach the
// vi.fn() mock bookkeeping (call counts, mock.calls, ...) on the mocked
// instance actually returned by getOrCreate() in this suite.
function asMock(session: unknown) {
  return session as unknown as {
    getOrCreatePage: ReturnType<typeof vi.fn>;
    getPage: ReturnType<typeof vi.fn>;
    closePage: ReturnType<typeof vi.fn>;
    listGroupTabs: ReturnType<typeof vi.fn>;
    setTabUrl: (groupId: string, tabId: string, url: string) => void;
    tabsByGroup: Map<string, unknown>;
    pagesByKey: Map<string, { lastUrl: string | null; dispatchInput: ReturnType<typeof vi.fn> }>;
    emitter: EventEmitter;
  };
}

function mockPage(session: unknown, groupId: string, tabId: string) {
  return asMock(session).pagesByKey.get(`${groupId}/${tabId}`)!;
}

async function flushMicrotasks(times = 30): Promise<void> {
  for (let i = 0; i < times; i++) await Promise.resolve();
}

describe('BrowserSessionManager', () => {
  let manager: BrowserSessionManager;

  beforeEach(() => {
    vi.useFakeTimers();
    manager = new BrowserSessionManager('/tmp/test-profiles');
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('creates a session on getOrCreate', async () => {
    const session = await manager.getOrCreate('test-server');
    expect(session.running).toBe(true);
    expect(session.start).toHaveBeenCalled();
  });

  it('returns existing session on second getOrCreate', async () => {
    const s1 = await manager.getOrCreate('test-server');
    const s2 = await manager.getOrCreate('test-server');
    expect(s1).toBe(s2);
  });

  it('getStatus returns running state', async () => {
    expect(manager.getStatus('test-server')).toEqual({ running: false, clientCount: 0, pages: [] });
    await manager.getOrCreate('test-server');
    expect(manager.getStatus('test-server')).toEqual({ running: true, clientCount: 0, pages: [] });
  });

  it('stop removes the session', async () => {
    const session = await manager.getOrCreate('test-server');
    await manager.stop('test-server');
    expect(session.stop).toHaveBeenCalled();
    expect(manager.getStatus('test-server')).toEqual({ running: false, clientCount: 0, pages: [] });
  });

  it('checkIdle starts idle timer when clientCount is 0', async () => {
    const session = await manager.getOrCreate('test-server');
    manager.checkIdle('test-server');

    vi.advanceTimersByTime(15 * 60 * 1000);
    await vi.runAllTimersAsync();

    expect(session.stop).toHaveBeenCalled();
  });

  it('checkIdle cancels timer when client connects', async () => {
    const session = await manager.getOrCreate('test-server');
    manager.checkIdle('test-server');

    (session as unknown as { _clientCount: number })._clientCount = 1;
    manager.checkIdle('test-server');

    vi.advanceTimersByTime(15 * 60 * 1000);

    expect(session.stop).not.toHaveBeenCalled();
  });

  it('stopAll stops all sessions', async () => {
    const s1 = await manager.getOrCreate('server-1');
    const s2 = await manager.getOrCreate('server-2');
    await manager.stopAll();
    expect(s1.stop).toHaveBeenCalled();
    expect(s2.stop).toHaveBeenCalled();
  });

  describe('keepalive', () => {
    it('forwards keepalive to the session for each group', async () => {
      const session = await manager.getOrCreate('test-server');
      manager.keepalive('test-server', ['g1', 'g2']);
      expect(session.keepaliveGroup).toHaveBeenCalledWith('g1');
      expect(session.keepaliveGroup).toHaveBeenCalledWith('g2');
    });

    it('is a no-op when the session does not exist', () => {
      expect(() => manager.keepalive('no-such-server', ['g1'])).not.toThrow();
    });
  });

  describe('closeGroup', () => {
    it('closes the group on the session and re-checks instance idle', async () => {
      const session = await manager.getOrCreate('test-server');
      await manager.closeGroup('test-server', 'g1');
      expect(session.closeGroup).toHaveBeenCalledWith('g1', { force: true });
    });

    it('is a no-op on the session when it does not exist, but still clears any snapshot', async () => {
      await expect(manager.closeGroup('no-such-server', 'g1')).resolves.toBeUndefined();
    });

    it('deletes the snapshot for the closed group (explicit close), so restoreGroupIfEmpty finds nothing', async () => {
      const session = await manager.getOrCreate('test-server');
      await session.getOrCreatePage('g1', 't1');
      asMock(session).setTabUrl('g1', 't1', 'https://example.com');

      await manager.closeGroup('test-server', 'g1');

      const callsBefore = asMock(session).getOrCreatePage.mock.calls.length;
      await manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      expect(asMock(session).getOrCreatePage.mock.calls.length).toBe(callsBefore);
    });
  });

  describe('snapshot + restoreGroupIfEmpty', () => {
    it('keeps the snapshot when the group empties via TTL-style closure (not explicit closeGroup)', async () => {
      const session = await manager.getOrCreate('test-server');
      await session.getOrCreatePage('g1', 't1');
      asMock(session).setTabUrl('g1', 't1', 'https://example.com');

      // Simulate the sweeper closing every tab in the group directly on the
      // session (bypassing manager.closeGroup, which is the "explicit close"
      // path) — this is what BrowserSession's own TTL sweep does.
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');

      expect(manager.getSnapshot('test-server', 'g1')).toEqual([{ tabId: 't1', url: 'https://example.com' }]);
    });

    it('restoreGroupIfEmpty recreates tabs from the snapshot and navigates each to its last URL', async () => {
      const session = await manager.getOrCreate('test-server');
      await session.getOrCreatePage('g1', 't1');
      asMock(session).setTabUrl('g1', 't1', 'https://example.com/a');
      await session.getOrCreatePage('g1', 't2'); // url stays null (no navigation yet)

      // Group empties out (TTL-style, snapshot preserved).
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');
      expect(session.listGroupTabs('g1')).toEqual([]);

      const restore = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      await restore.waitForCreation();
      await flushMicrotasks();

      expect(session.getOrCreatePage).toHaveBeenCalledWith('g1', 't1');
      expect(session.getOrCreatePage).toHaveBeenCalledWith('g1', 't2');
      const pageT1 = asMock(session).pagesByKey.get('g1/t1')!;
      const pageT2 = asMock(session).pagesByKey.get('g1/t2')!;
      expect(pageT1.dispatchInput).toHaveBeenCalledWith({ type: 'navigate', url: 'https://example.com/a' });
      expect(pageT2.dispatchInput).not.toHaveBeenCalled(); // null url -> no navigate
    });

    it('creates every saved tab at once in snapshot order, so the list is never empty during restore', async () => {
      const session = await manager.getOrCreate('test-server');
      await session.getOrCreatePage('g1', 't1');
      asMock(session).setTabUrl('g1', 't1', 'https://example.com/a');
      const pageT1 = mockPage(session, 'g1', 't1');
      await session.getOrCreatePage('g1', 't2');
      asMock(session).setTabUrl('g1', 't2', 'https://example.com/b');
      const pageT2 = mockPage(session, 'g1', 't2');
      await session.getOrCreatePage('g1', 't3'); // null url
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');

      let releaseT1!: () => void;
      pageT1.dispatchInput.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseT1 = resolve; }));
      pageT2.dispatchInput.mockImplementation(() => new Promise<void>(() => {}));
      asMock(session).getOrCreatePage.mockClear();

      const restore = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');

      // Immediately: all tabs are listed in snapshot order and addresses are assigned.
      expect(session.listGroupTabs('g1').map((t) => t.tabId)).toEqual(['t1', 't2', 't3']);
      expect(asMock(session).getOrCreatePage.mock.calls).toEqual([
        ['g1', 't1'],
        ['g1', 't2'],
        ['g1', 't3'],
      ]);
      expect(restore.hasTab('t1')).toBe(true);
      expect(restore.hasTab('t2')).toBe(true);
      expect(restore.hasTab('t3')).toBe(true);
      expect(restore.hasTab('t4')).toBe(false);

      // Creation settles without waiting for any navigation (t1/t2 gotos are stalled).
      await restore.waitForCreation();
      await flushMicrotasks();
      expect(pageT1.dispatchInput).toHaveBeenCalledWith({ type: 'navigate', url: 'https://example.com/a' });
      expect(pageT2.dispatchInput).toHaveBeenCalledWith({ type: 'navigate', url: 'https://example.com/b' });
      expect(manager.getSnapshot('test-server', 'g1')).toEqual([
        { tabId: 't1', url: 'https://example.com/a' },
        { tabId: 't2', url: 'https://example.com/b' },
        { tabId: 't3', url: null },
      ]);
      releaseT1();
    });

    it('navigates restored tabs independently with at most three gotos at a time', async () => {
      const session = await manager.getOrCreate('test-server');
      const resolvers = new Map<string, () => void>();
      for (const tabId of ['t1', 't2', 't3', 't4', 't5']) {
        await session.getOrCreatePage('g1', tabId);
        asMock(session).setTabUrl('g1', tabId, `https://${tabId}.test/`);
        const page = mockPage(session, 'g1', tabId);
        page.dispatchInput.mockImplementation(() => new Promise<void>((resolve) => { resolvers.set(tabId, resolve); }));
      }
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');

      const restore = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      await restore.waitForCreation();
      await flushMicrotasks();
      expect([...resolvers.keys()]).toEqual(['t1', 't2', 't3']);

      resolvers.get('t1')!();
      await flushMicrotasks();
      expect([...resolvers.keys()]).toEqual(['t1', 't2', 't3', 't4']);

      resolvers.get('t2')!();
      await flushMicrotasks();
      expect([...resolvers.keys()]).toEqual(['t1', 't2', 't3', 't4', 't5']);

      for (const resolve of resolvers.values()) resolve();
      await flushMicrotasks();
      expect(asMock(session).pagesByKey.get('g1/t4')!.dispatchInput).toHaveBeenCalledTimes(1);
    });

    it('a stalled goto does not hold another tab, and user navigation cancels restore for that tab', async () => {
      const session = await manager.getOrCreate('test-server');
      await session.getOrCreatePage('g1', 't1');
      asMock(session).setTabUrl('g1', 't1', 'https://old-t1.test/');
      const pageT1 = mockPage(session, 'g1', 't1');
      await session.getOrCreatePage('g1', 't2');
      asMock(session).setTabUrl('g1', 't2', 'https://old-t2.test/');
      const pageT2 = mockPage(session, 'g1', 't2');
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');

      let releaseT1!: () => void;
      pageT1.dispatchInput.mockImplementationOnce(() => new Promise<void>((resolve) => { releaseT1 = resolve; }));
      pageT2.dispatchInput.mockClear();

      const restore = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      // The user opens another URL in t2 before restore navigates it.
      manager.noteUserNavigation('test-server', 'g1', 't2');
      await restore.waitForCreation();
      await flushMicrotasks();

      expect(pageT1.dispatchInput).toHaveBeenCalledWith({ type: 'navigate', url: 'https://old-t1.test/' });
      expect(pageT2.dispatchInput).not.toHaveBeenCalled();

      await (pageT2.dispatchInput as unknown as (input: unknown) => Promise<void>)({ type: 'navigate', url: 'https://user-t2.test/' });
      asMock(session).setTabUrl('g1', 't2', 'https://user-t2.test/');
      expect(manager.getSnapshot('test-server', 'g1')).toEqual([
        { tabId: 't1', url: 'https://old-t1.test/' },
        { tabId: 't2', url: 'https://user-t2.test/' },
      ]);

      // A navigating tab is also cancelled: resolving the old goto does not schedule another.
      manager.noteUserNavigation('test-server', 'g1', 't1');
      releaseT1();
      await flushMicrotasks();
      expect(pageT1.dispatchInput).toHaveBeenCalledTimes(1);
    });

    it('cancels a queued restore navigation when the user navigates its tab', async () => {
      const session = await manager.getOrCreate('test-server');
      const resolvers = new Map<string, () => void>();
      for (const tabId of ['t1', 't2', 't3', 't4']) {
        await session.getOrCreatePage('g1', tabId);
        asMock(session).setTabUrl('g1', tabId, `https://${tabId}.test/`);
        const page = mockPage(session, 'g1', tabId);
        page.dispatchInput.mockImplementation(() => new Promise<void>((resolve) => { resolvers.set(tabId, resolve); }));
      }
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');

      const restore = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      await restore.waitForCreation();
      await flushMicrotasks();
      expect([...resolvers.keys()]).toEqual(['t1', 't2', 't3']);

      manager.noteUserNavigation('test-server', 'g1', 't4');
      resolvers.get('t1')!();
      await flushMicrotasks();
      expect(resolvers.has('t4')).toBe(false);
      expect(asMock(session).pagesByKey.get('g1/t4')!.dispatchInput).not.toHaveBeenCalled();
      for (const resolve of resolvers.values()) resolve();
    });

    it('removes a closed tab from the table and snapshot and never recreates it', async () => {
      const session = await manager.getOrCreate('test-server');
      await session.getOrCreatePage('g1', 't1');
      asMock(session).setTabUrl('g1', 't1', 'https://t1.test/');
      await session.getOrCreatePage('g1', 't2');
      asMock(session).setTabUrl('g1', 't2', 'https://t2.test/');
      await session.getOrCreatePage('g1', 't3');
      asMock(session).setTabUrl('g1', 't3', 'https://t3.test/');
      asMock(session).pagesByKey.delete('g1/t1');
      type MockRestorePage = { lastUrl: string | null; dispatchInput: ReturnType<typeof vi.fn> };
      const delayedPageT1: MockRestorePage = { lastUrl: null, dispatchInput: vi.fn(async () => {}) };
      let resolveT1!: (page: MockRestorePage) => void;
      const originalGet = asMock(session).getOrCreatePage.getMockImplementation() as
        (groupId: string, tabId: string) => Promise<unknown>;
      asMock(session).getOrCreatePage.mockImplementation((groupId: string, tabId: string) => {
        if (groupId === 'g1' && tabId === 't1') {
          return new Promise<MockRestorePage>((resolve) => { resolveT1 = resolve; });
        }
        return originalGet(groupId, tabId);
      });
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');

      const restore = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      manager.noteTabClosed('test-server', 'g1', 't1');
      expect(restore.hasTab('t1')).toBe(false);
      expect(restore.hasTab('t2')).toBe(true);

      resolveT1(delayedPageT1);
      asMock(session).pagesByKey.set('g1/t1', delayedPageT1);
      await restore.waitForCreation();
      await flushMicrotasks();

      expect(asMock(session).closePage).toHaveBeenCalledWith('g1', 't1');
      expect(delayedPageT1.dispatchInput).not.toHaveBeenCalled();
      expect(manager.getSnapshot('test-server', 'g1')).toEqual([
        { tabId: 't2', url: 'https://t2.test/' },
        { tabId: 't3', url: 'https://t3.test/' },
      ]);

      // A later restore (e.g. after another TTL expiry) does not bring t1 back.
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');
      asMock(session).getOrCreatePage.mockClear();
      asMock(session).getOrCreatePage.mockImplementation(originalGet);
      const second = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      await second.waitForCreation();
      await flushMicrotasks();
      expect(second.hasTab('t1')).toBe(false);
      expect(asMock(session).getOrCreatePage.mock.calls).toEqual([['g1', 't2'], ['g1', 't3']]);
    });

    it('two connections during restore do not duplicate tabs or navigate a tab twice', async () => {
      const session = await manager.getOrCreate('test-server');
      await session.getOrCreatePage('g1', 't1');
      asMock(session).setTabUrl('g1', 't1', 'https://t1.test/');
      await session.getOrCreatePage('g1', 't2');
      asMock(session).setTabUrl('g1', 't2', 'https://t2.test/');
      asMock(session).tabsByGroup.delete('g1');
      asMock(session).emitter.emit('group-tabs-changed', 'g1');
      asMock(session).getOrCreatePage.mockClear();

      const first = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      const second = manager.restoreGroupIfEmpty(session, 'test-server', 'g1');
      expect(second.hasTab('t1')).toBe(true);
      expect(second.hasTab('t2')).toBe(true);
      await Promise.all([first.waitForTab('t1'), second.waitForTab('t1')]);
      await Promise.all([first.waitForCreation(), second.waitForCreation()]);
      await flushMicrotasks();

      expect(asMock(session).getOrCreatePage.mock.calls).toEqual([['g1', 't1'], ['g1', 't2']]);
      expect(session.listGroupTabs('g1').map((t) => t.tabId)).toEqual(['t1', 't2']);
      expect(asMock(session).pagesByKey.get('g1/t1')!.dispatchInput).toHaveBeenCalledTimes(1);
      expect(asMock(session).pagesByKey.get('g1/t2')!.dispatchInput).toHaveBeenCalledTimes(1);
    });

    it('restoreGroupIfEmpty is a no-op when the group already has live tabs', async () => {
      const session = await manager.getOrCreate('test-server');
      await session.getOrCreatePage('g1', 't1');
      const callsBefore = asMock(session).getOrCreatePage.mock.calls.length;

      await manager.restoreGroupIfEmpty(session, 'test-server', 'g1');

      expect(asMock(session).getOrCreatePage.mock.calls.length).toBe(callsBefore);
    });

    it('restoreGroupIfEmpty is a no-op when there is no snapshot for the group', async () => {
      const session = await manager.getOrCreate('test-server');
      await manager.restoreGroupIfEmpty(session, 'test-server', 'never-opened');
      expect(session.getOrCreatePage).not.toHaveBeenCalled();
    });
  });
});
