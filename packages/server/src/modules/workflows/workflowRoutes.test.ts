import { describe, expect, it } from 'vitest';
import { countAnswerCombinations, enumerateRoutes, skipsStep } from './workflowRoutes';

const running = (steps: Parameters<typeof enumerateRoutes>[0]): string[] => enumerateRoutes(steps)
  .map((route) => `${[...route.answers.values()].join(',')}: ${[...route.running].join(' ')}`);

describe('skipsStep', () => {
  const ran = (id: string): boolean => id !== 'gone';
  const answer = (): string => 'yes';

  it('skips on an answer that was not given, also when the step asked was skipped', () => {
    expect(skipsStep({ after: ['q'], when: { q: 'yes' } }, ran, answer)).toBe(false);
    expect(skipsStep({ after: ['q'], when: { q: 'no' } }, ran, answer)).toBe(true);
    expect(skipsStep({ after: ['gone', 'a'], when: { gone: 'yes' } }, ran, answer)).toBe(true);
  });

  it('skips a step whose every dependency was skipped, and no step without one', () => {
    expect(skipsStep({ after: ['gone'] }, ran, answer)).toBe(true);
    expect(skipsStep({ after: ['gone', 'a'] }, ran, answer)).toBe(false);
    expect(skipsStep({ after: [] }, ran, answer)).toBe(false);
  });
});

describe('enumerateRoutes', () => {
  it('runs every step on the one route of a workflow without an evaluation', () => {
    expect(running([{ id: 'a', after: [] }, { id: 'b', after: ['a'] }])).toEqual([': a b']);
  });

  it('follows each answer, an evaluation inside a branch and the join', () => {
    expect(running([
      { id: 'size', after: [], choices: ['small', 'large'] },
      { id: 'kind', after: ['size'], when: { size: 'large' }, choices: ['x', 'y'] },
      { id: 'x', after: ['kind'], when: { kind: 'x' } },
      { id: 'end', after: ['size', 'x'] },
    ])).toEqual([
      'small,x: size end',
      'small,y: size end',
      'large,x: size kind x end',
      'large,y: size kind end',
    ]);
  });

  it('counts the combinations without making them', () => {
    expect(countAnswerCombinations(Array.from({ length: 50 }, () => ({ choices: ['a', 'b'] })))).toBe(2 ** 50);
    expect(countAnswerCombinations([{}, { choices: ['a', 'a', 'b'] }])).toBe(2);
  });
});
