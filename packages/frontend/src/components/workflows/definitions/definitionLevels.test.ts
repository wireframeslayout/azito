import { describe, expect, it } from 'vitest';
import { byLevel } from './definitionLevels';

const seen = (steps: Parameters<typeof byLevel>[0]) => byLevel(steps)
  .map(({ relation, steps: grouped }) => `${relation}: ${grouped.map((step) => (step as { id: string }).id).join(' ')}`);

describe('byLevel', () => {
  it('puts together the steps that wait equally long, side by side', () => {
    expect(seen([{ id: 'a', after: [] }, { id: 'b', after: ['a'] }, { id: 'c', after: ['a'] }, { id: 'd', after: ['b', 'c'] }]))
      .toEqual(['beside: a', 'beside: b c', 'beside: d']);
  });

  it('says one of them goes on where the answers exclude each other, also for what waits for a branch', () => {
    expect(seen([
      { id: 'q', after: [] },
      { id: 'x', after: ['q'], when: { q: 'yes' } }, { id: 'y', after: ['q'], when: { q: 'no' } },
      { id: 'x2', after: ['x'] }, { id: 'y2', after: ['y'] },
    ])).toEqual(['beside: q', 'oneOf: x y', 'oneOf: x2 y2']);
  });

  it('says the answers decide some where only some exclude each other', () => {
    expect(seen([
      { id: 'q', after: [] },
      { id: 'x', after: ['q'], when: { q: 'yes' } }, { id: 'y', after: ['q'], when: { q: 'no' } }, { id: 'z', after: ['q'] },
    ])).toEqual(['beside: q', 'mixed: x y z']);
  });
});
