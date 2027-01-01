import { describe, expect, it } from 'vitest';
import { decidePush, type PushVerdict } from './pushVerdict';

const missing: PushVerdict = { type: 'missing', lacks: [{ kind: 'uncommitted', files: 3 }, { kind: 'not_pushed' }] };

describe('what follows from the check of a push', () => {
  it('tells the agent once what is missing, then asks a person', () => {
    expect(decidePush(missing, false)).toEqual({ type: 'tell', lacks: [{ kind: 'uncommitted', files: 3 }, { kind: 'not_pushed' }] });
    expect(decidePush(missing, true)).toEqual({ type: 'ask', reason: 'push_uncommitted: 3; push_not_pushed' });
  });

  it('has the agent open the PR where the hub has no key, then goes on without having checked it', () => {
    expect(decidePush({ type: 'keyless_no_pr' }, false)).toEqual({ type: 'tell', lacks: [{ kind: 'no_pr' }] });
    expect(decidePush({ type: 'keyless_no_pr' }, true)).toEqual({ type: 'pass', pushCheck: 'pr_not_checked', prUrl: null });
  });

  it('never counts what cannot be checked, or nothing to push, as done', () => {
    for (const told of [false, true]) {
      expect(decidePush({ type: 'no_changes' }, told)).toEqual({ type: 'ask', reason: 'push_no_changes' });
      expect(decidePush({ type: 'unverifiable', code: 'origin_unreadable' }, told))
        .toEqual({ type: 'ask', reason: 'push_unverifiable: origin_unreadable' });
    }
  });
});
