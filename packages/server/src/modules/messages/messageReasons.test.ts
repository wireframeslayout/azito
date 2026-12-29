import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { messageReasonGroup } from '@azito/shared';

describe('message reasons', () => {
  it('has wording for every reason written in this module', () => {
    const reasons = readdirSync(__dirname)
      .filter((file) => file.endsWith('.ts') && !file.endsWith('.test.ts'))
      .flatMap((file) => [...readFileSync(join(__dirname, file), 'utf8').matchAll(/reason(?:: | = )'([^']+)'/g)].map((match) => match[1]));
    expect(reasons).toEqual(expect.arrayContaining(['no_wake_path', 'unread_in_terminal', 'messaging_off']));
    expect([...new Set(reasons)].filter((reason) => messageReasonGroup(reason) === null)).toEqual([]);
  });

  // Passed on from a thrown error (a refusal before the start, or the OS's own code), so not found by reading this module.
  it('has wording for the reasons that are passed on from errors', () => {
    expect(['isolated_server', 'server_not_found', 'ECONNREFUSED', 'EACCES'].map(messageReasonGroup))
      .toEqual(['stalled', 'stalled', 'agentNotRunning', 'notNow']);
  });

  // Thrown while a recorded notice is being delivered: its turn is failed, and the message is never sent again.
  it('promises no retry for a start that failed, which is not sent again', () => {
    expect(['start_failed', 'server_changed'].map(messageReasonGroup)).toEqual([null, null]);
  });
});
