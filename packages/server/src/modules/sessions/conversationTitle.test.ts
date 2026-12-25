import { expect, it } from 'vitest';
import { titleFromMessage } from './conversationTitle';

it('takes the first line with something on it, and cuts a long one by characters', () => {
  expect(titleFromMessage('\n  ログインを  直して \n詳しくは…')).toBe('ログインを 直して');
  expect([...titleFromMessage('😀'.repeat(80))!]).toHaveLength(60);
  expect(titleFromMessage('  \n ')).toBeNull();
});
