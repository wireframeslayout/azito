import { describe, expect, it } from 'vitest';
import { wakePathOf } from './terminalMessaging';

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
