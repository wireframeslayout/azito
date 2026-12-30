import { describe, it, expect, vi, beforeEach, afterEach } from 'vitest';
import { BrowserPage } from '../BrowserPage';

describe('BrowserPage picture after a resize', () => {
  let send: ReturnType<typeof vi.fn>;
  let page: BrowserPage;
  const sent = () => send.mock.calls.map(([method]) => method);

  beforeEach(() => {
    vi.useFakeTimers();
    send = vi.fn(async () => {});
    page = new BrowserPage({ setViewportSize: vi.fn(async () => {}), close: vi.fn(async () => {}) } as never);
    (page as unknown as { cdp: unknown }).cdp = { send, detach: vi.fn(async () => {}) };
  });

  afterEach(() => {
    vi.useRealTimers();
  });

  it('starts the screencast again once, after the size has stopped changing', async () => {
    for (let width = 500; width < 700; width += 20) {
      await page.dispatchInput({ type: 'resize', width, height: 600 });
      await vi.advanceTimersByTimeAsync(100);
    }
    expect(sent()).toEqual([]);

    await vi.advanceTimersByTimeAsync(1000);
    expect(sent()).toEqual(['Page.stopScreencast', 'Page.startScreencast']);
  });

  it('sends nothing for a page closed before the size settled', async () => {
    await page.dispatchInput({ type: 'resize', width: 800, height: 600 });
    await page.close();
    send.mockClear();
    await vi.advanceTimersByTimeAsync(1000);
    expect(sent()).toEqual([]);
  });
});
