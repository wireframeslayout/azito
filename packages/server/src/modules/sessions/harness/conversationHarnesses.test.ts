import { describe, expect, it } from 'vitest';
import { claudeProcesses } from '../host/harness/claudeHostHarness';
import { conversationHarness, processesOf } from './conversationHarnesses';

describe('the harnesses', () => {
  it('refuses one it does not have, and never answers another for it', () => {
    expect(conversationHarness('claude').label).toBe('Claude Code');
    expect(() => conversationHarness('other')).toThrow(expect.objectContaining({ status: 409, code: 'harness_unsupported' }));
  });

  it.each(['claude', undefined])('looks for the known programs where the harness is %s', (name) => {
    expect(processesOf(name)).toEqual([claudeProcesses]);
  });

  // Not being able to tell what to look for is not "nothing runs".
  it('takes any program that names the conversation for one of an unknown harness, and ends none by that', () => {
    const [unknown] = processesOf('other');
    const ids = new Set(['id-1']);
    expect(unknown.opensConversation(['other', '--resume=id-1'], ids)).toBe(true);
    expect(unknown.opensConversation(['other', '--resume', 'id-2'], ids)).toBe(false);
    expect(unknown.mayBe({ owner: 'mine', name: 'other.exe' })).toBe(true);
    expect(unknown.isProcess(['other', 'id-1'])).toBe(false);
  });
});
