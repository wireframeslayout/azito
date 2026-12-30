import { describe, it, expect, vi } from 'vitest';
import { EventEmitter } from 'node:events';
import { BrowserSessionManager } from '../BrowserSessionManager';

const contexts: EventEmitter[] = [];

vi.mock('playwright', () => ({
  chromium: {
    launchPersistentContext: async () => {
      const context = Object.assign(new EventEmitter(), {
        pages: () => [],
        newPage: async () => ({}),
        close: async () => {},
      });
      contexts.push(context);
      return context;
    },
  },
}));

vi.mock('../CdpEndpoint', () => ({
  removeDevToolsPortFile: async () => {},
  CdpEndpoint: class {
    problem = null;
    ensure = async () => {};
    close = vi.fn(async () => {});
  },
}));

describe('a browser that went away on its own', () => {
  it('is no longer running, and is started again at the next use', async () => {
    const manager = new BrowserSessionManager('/tmp/test-profiles');
    const first = await manager.getOrCreate('local');

    contexts[0].emit('close');
    expect(manager.getStatus('local').running).toBe(false);

    const second = await manager.getOrCreate('local');
    expect(second).not.toBe(first);
    expect(second.running).toBe(true);
    expect(contexts).toHaveLength(2);
    await manager.stopAll();
  });
});
