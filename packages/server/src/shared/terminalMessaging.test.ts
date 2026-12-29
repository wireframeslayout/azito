import { describe, expect, it } from 'vitest';
import { canMessage, wakePathOf } from './terminalMessaging';

describe('wakePathOf', () => {
  const platforms: Array<NodeJS.Platform | null | undefined> = ['linux', 'darwin', 'win32', null, undefined];
  const serverTypes: Array<string | null | undefined> = ['local', 'agent', 'ssh', '', null, undefined];
  const workerTypes: Array<string | null | undefined> = ['claude', 'codex', 'generic', null, undefined];
  const ownerTypes: Array<string | null | undefined> = ['project', 'chat', 'task', null, undefined];

  it('gives Claude Code the socket and Codex the queue on the hub\'s own Linux machine, outside a task window', () => {
    for (const ownerType of ['project', 'chat', null, undefined]) {
      expect(wakePathOf({ platform: 'linux', serverType: 'local', workerType: 'claude', ownerType })).toBe('claude_socket');
      expect(wakePathOf({ platform: 'linux', serverType: 'local', workerType: 'codex', ownerType })).toBe('codex_queue');
    }
  });

  it('returns null for every other combination', () => {
    for (const platform of platforms) {
      for (const serverType of serverTypes) {
        for (const workerType of workerTypes) {
          for (const ownerType of ownerTypes) {
            const expected = platform === 'linux' && serverType === 'local' && ownerType !== 'task'
              ? (workerType === 'claude' ? 'claude_socket' : workerType === 'codex' ? 'codex_queue' : null)
              : null;
            expect(wakePathOf({ platform, serverType, workerType, ownerType }), JSON.stringify({ platform, serverType, workerType, ownerType })).toBe(expected);
          }
        }
      }
    }
  });
});

describe('canMessage', () => {
  const platforms: Array<NodeJS.Platform | null | undefined> = ['linux', 'darwin', 'win32', null, undefined];
  const serverTypes: Array<string | null | undefined> = ['local', 'agent', 'ssh', '', null, undefined];
  const workerTypes: Array<string | null | undefined> = ['claude', 'codex', 'generic', 'unknown', '', null, undefined];
  const ownerTypes: Array<string | null | undefined> = ['project', 'chat', 'task', null, undefined];

  it('accepts an agent window on the hub\'s own Linux machine, outside a task window', () => {
    for (const workerType of ['claude', 'codex', 'generic']) {
      for (const ownerType of ['project', 'chat', null, undefined]) {
        expect(canMessage({ platform: 'linux', serverType: 'local', workerType, ownerType })).toBe(true);
      }
    }
  });

  it('refuses every other combination (other OS, remote server, task window, shell-only window)', () => {
    for (const platform of platforms) {
      for (const serverType of serverTypes) {
        for (const workerType of workerTypes) {
          for (const ownerType of ownerTypes) {
            const expected = platform === 'linux' && serverType === 'local' && ownerType !== 'task'
              && (workerType === 'claude' || workerType === 'codex' || workerType === 'generic');
            expect(canMessage({ platform, serverType, workerType, ownerType }), JSON.stringify({ platform, serverType, workerType, ownerType })).toBe(expected);
          }
        }
      }
    }
  });

  it('includes every target with a wake path', () => {
    for (const workerType of workerTypes) {
      for (const ownerType of ownerTypes) {
        if (wakePathOf({ platform: 'linux', serverType: 'local', workerType, ownerType }) !== null) {
          expect(canMessage({ platform: 'linux', serverType: 'local', workerType, ownerType })).toBe(true);
        }
      }
    }
  });
});
