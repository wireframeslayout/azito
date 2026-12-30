import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BrowserSessionManager } from '../BrowserSessionManager';
import type { BrowserSession } from '../BrowserSession';

vi.mock('playwright', () => ({
  chromium: {
    launchPersistentContext: async () => ({
      pages: () => [],
      newPage: async () => ({}),
      close: async () => {},
      on: () => {},
    }),
  },
}));

vi.mock('../CdpEndpoint', () => ({
  removeDevToolsPortFile: async () => {},
  CdpEndpoint: class {
    problem = null;
    ensure = async () => {};
    close = async () => {};
  },
}));

vi.mock('../BrowserPage', async () => {
  const actual = await vi.importActual('../BrowserPage');
  let targets = 0;
  class MockBrowserPage {
    targetId = `target-${++targets}`;
    clientCount = 0;
    lastUrl = null;
    loading = false;
    title = null;
    start = async () => {};
    close = vi.fn(async () => {});
    onUrl = () => () => {};
    onLoading = () => () => {};
    onTitle = () => () => {};
  }
  return { ...actual, BrowserPage: MockBrowserPage };
});

const MINUTE = 60 * 1000;

describe('a browser an agent operates over CDP', () => {
  let manager: BrowserSessionManager;
  let session: BrowserSession;
  let targetId: string;

  beforeEach(async () => {
    vi.useFakeTimers();
    manager = new BrowserSessionManager('/tmp/test-profiles');
    session = await manager.getOrCreate('local');
    targetId = (await session.getOrCreatePage('agent-1', 't1')).targetId!;
  });

  afterEach(async () => {
    await manager.stopAll();
    vi.useRealTimers();
  });

  const hasGroup = () => session.getPage('agent-1', 't1') !== undefined;
  const isRunning = () => manager.getStatus('local').running;

  /** One command a minute, for `minutes` minutes. */
  async function operate(minutes: number): Promise<void> {
    for (let i = 0; i < minutes; i++) {
      session.noteCdpActivity(targetId);
      await vi.advanceTimersByTimeAsync(MINUTE);
    }
  }

  /** A person opens the screen and leaves it again. */
  function lookAndLeave(): void {
    session.incrementGroupClient('agent-1');
    manager.checkIdle('local');
    session.decrementGroupClient('agent-1');
    manager.checkIdle('local');
  }

  it('stays while the agent works for 20 minutes', async () => {
    await operate(20);
    expect(hasGroup()).toBe(true);
  });

  it('closes the group 5 minutes after the last command, the connection staying open', async () => {
    await operate(10);
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(hasGroup()).toBe(true);
    await vi.advanceTimersByTimeAsync(3 * MINUTE);
    expect(hasGroup()).toBe(false);
  });

  it('stays after a person has looked and left, while the agent goes on', async () => {
    lookAndLeave();
    await operate(20);
    expect(hasGroup()).toBe(true);
    expect(isRunning()).toBe(true);

    await vi.advanceTimersByTimeAsync(17 * MINUTE);
    expect(hasGroup()).toBe(false);
    expect(isRunning()).toBe(false);
  });

  it('closes the group after 5 minutes and the browser after 15 when nobody uses it', async () => {
    lookAndLeave();
    await vi.advanceTimersByTimeAsync(7 * MINUTE);
    expect(hasGroup()).toBe(false);
    expect(isRunning()).toBe(true);
    await vi.advanceTimersByTimeAsync(8 * MINUTE);
    expect(isRunning()).toBe(false);
  });

  it('keeps a browser held for 30 minutes past the 15, and closes it after the hold', async () => {
    session.setGroupHold('agent-1', Date.now() + 30 * MINUTE);
    lookAndLeave();
    await vi.advanceTimersByTimeAsync(20 * MINUTE);
    expect(hasGroup()).toBe(true);
    expect(isRunning()).toBe(true);

    await vi.advanceTimersByTimeAsync(13 * MINUTE);
    expect(isRunning()).toBe(false);
  });

  it('keeps the browser, not the group, for commands that went to no page of a group', async () => {
    lookAndLeave();
    for (let i = 0; i < 20; i++) {
      session.noteCdpActivity(null);
      await vi.advanceTimersByTimeAsync(MINUTE);
    }
    expect(hasGroup()).toBe(false);
    expect(isRunning()).toBe(true);
  });
});
