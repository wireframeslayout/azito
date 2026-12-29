import { describe, expect, it } from 'vitest';
import { HubRolledBackError } from '../api/hubVersion';
import { outcomeOf } from './requestOutcome';

describe('outcomeOf when the hub was rolled back', () => {
  it('is a refusal for what never left, and unknown for what did', async () => {
    expect((await outcomeOf(Promise.reject(new HubRolledBackError(false)))).kind).toBe('refused');
    expect((await outcomeOf(Promise.reject(new HubRolledBackError(true)))).kind).toBe('unknown');
  });
});
