import { expect, it } from 'vitest';
import { mentionAt } from './fileMention';

it('finds the @ word at the caret only', () => {
  expect(mentionAt('see @src/a', 10)).toEqual({ start: 4, query: 'src/a' });
  expect(mentionAt('a@example', 9)).toBeNull();
  expect(mentionAt('@a done', 7)).toBeNull();
});
