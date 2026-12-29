import { describe, expect, it } from 'vitest';
import { claudeProcesses } from '../host/harness/claudeHostHarness';
import { conversationHarness, processesOf } from './conversationHarnesses';

describe('the harnesses', () => {
  it('refuses one it does not have, and never answers another for it', () => {
    expect(conversationHarness('claude').label).toBe('Claude Code');
    expect(() => conversationHarness('other')).toThrow(expect.objectContaining({ status: 409, code: 'harness_unsupported' }));
  });

  // A row that is gone or unknown: not being able to tell what to look for is not "nothing runs".
  it.each(['claude', 'other', undefined])('looks for every known program where the harness is %s', (name) => {
    expect(processesOf(name)).toEqual([claudeProcesses]);
  });
});
