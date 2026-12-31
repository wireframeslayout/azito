import { expect, it } from 'vitest';
import { byLevel } from './stepLevels';

const relations = (steps: Parameters<typeof byLevel>[0]) => byLevel(steps).filter((level) => level.steps.length > 1).map((level) => level.relation);
const size = { id: 'size', after: [] };
const small = { id: 'small', after: ['size'], when: { size: 'small' } };
const large = { id: 'large', after: ['size'], when: { size: 'large' } };

it('says that one goes on of branches that wait for different answers, also further down them', () => {
  expect(relations([size, small, large, { id: 'a', after: ['small'] }, { id: 'b', after: ['large'] }])).toEqual(['oneOf', 'oneOf']);
});

it('says side by side of what all goes on, also after branches have met', () => {
  expect(relations([size, small, large, { id: 'a', after: ['small', 'large'] }, { id: 'b', after: ['small', 'large'] }])).toEqual(['oneOf', 'beside']);
});

it('says that the answers decide some where only part of them exclude each other', () => {
  expect(relations([size, small, large, { id: 'always', after: ['size'] }])).toEqual(['mixed']);
});

it('puts together the steps that wait equally long, in the order they can begin', () => {
  const levels = byLevel([{ id: 'a', after: [] }, { id: 'b', after: ['a'] }, { id: 'c', after: ['a'] }, { id: 'd', after: ['b', 'c'] }]);
  expect(levels.map(({ relation, steps }) => [relation, ...steps.map((step) => step.id)])).toEqual([['beside', 'a'], ['beside', 'b', 'c'], ['beside', 'd']]);
});
