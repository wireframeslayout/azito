import { expect, it } from 'vitest';
import { completeMention, mentionAt } from './fileMention';

it('finds the @ word at the caret only', () => {
  expect(mentionAt('see @src/a', 10)).toEqual({ start: 4, query: 'src/a' });
  expect(mentionAt('a@example', 9)).toBeNull();
  expect(mentionAt('@a done', 7)).toBeNull();
});

it('puts the path where the word was and the caret after it', () => {
  expect(completeMention('see @sr now', { start: 4, query: 'sr' }, 'src/a.ts')).toEqual({ text: 'see @src/a.ts now', caret: 14 });
});
