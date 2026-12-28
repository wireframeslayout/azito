import { expect, it } from 'vitest';
import { titleFromMessage, titleSourceOf } from './conversationTitle';

it('takes the first line with something on it, and cuts a long one by characters', () => {
  expect(titleFromMessage('\n  ログインを  直して \n詳しくは…')).toBe('ログインを 直して');
  expect([...titleFromMessage('😀'.repeat(80))!]).toHaveLength(60);
  expect(titleFromMessage('  \n ')).toBeNull();
});

const attached = (name: string, home = '/home/u') => `${home}/.azito/attachments/g2-s1/1700000000000_0123abcd_${name}`;

it('leaves the attached paths out, and names a message of files only by the files', () => {
  expect(titleFromMessage(`これを直して ${attached('a.png')}`)).toBe('これを直して');
  expect(titleFromMessage(`${attached('a.png')} ${attached('notes.txt')}`)).toBe('a.png, notes.txt');
  expect(titleSourceOf('C:\\Users\\John Doe\\.azito\\attachments\\g2-w3\\1700000000000_0123abcd_a.png')).toBe('a.png');
});
