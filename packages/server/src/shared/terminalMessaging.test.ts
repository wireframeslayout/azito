import { describe, expect, it } from 'vitest';
import { isTerminalDeliverable } from './terminalMessaging';

describe('isTerminalDeliverable', () => {
  it('accepts Claude Code on the hub\'s own Linux machine, outside a task window', () => {
    expect(isTerminalDeliverable({ platform: 'linux', serverType: 'local', workerType: 'claude', ownerType: 'project' })).toBe(true);
    expect(isTerminalDeliverable({ platform: 'linux', serverType: 'local', workerType: 'claude', ownerType: 'chat' })).toBe(true);
    expect(isTerminalDeliverable({ platform: 'linux', serverType: 'local', workerType: 'claude', ownerType: null })).toBe(true);
    expect(isTerminalDeliverable({ platform: 'linux', serverType: 'local', workerType: 'claude' })).toBe(true);
  });

  it('refuses every other platform, server, worker and owner', () => {
    expect(isTerminalDeliverable({ platform: 'darwin', serverType: 'local', workerType: 'claude', ownerType: 'project' })).toBe(false);
    expect(isTerminalDeliverable({ platform: 'win32', serverType: 'local', workerType: 'claude', ownerType: 'project' })).toBe(false);
    expect(isTerminalDeliverable({ platform: null, serverType: 'local', workerType: 'claude', ownerType: 'project' })).toBe(false);
    expect(isTerminalDeliverable({ platform: 'linux', serverType: 'agent', workerType: 'claude', ownerType: 'project' })).toBe(false);
    expect(isTerminalDeliverable({ platform: 'linux', serverType: 'local', workerType: 'codex', ownerType: 'project' })).toBe(false);
    expect(isTerminalDeliverable({ platform: 'linux', serverType: 'local', workerType: null, ownerType: 'project' })).toBe(false);
    expect(isTerminalDeliverable({ platform: 'linux', serverType: 'local', workerType: 'claude', ownerType: 'task' })).toBe(false);
  });
});
