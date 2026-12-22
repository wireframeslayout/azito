import { expect, it } from 'vitest';
import { RenamedTargets } from './renamedTargets';

it('follows a window through several renames, and forgets it when the first name comes back', () => {
  const renamed = new RenamedTargets();
  renamed.record('srv', 's:a', 's:b');
  renamed.record('srv', 's:b', 's:c');
  expect(renamed.currentOf('srv', 's:a')).toBe('s:c');
  expect(renamed.originalOf('srv', 's:c')).toBe('s:a');
  expect(renamed.originalOf('srv', 's:b')).toBe('s:b');
  expect(renamed.currentOf('other', 's:a')).toBe('s:a');
  renamed.record('srv', 's:c', 's:a');
  expect(renamed.currentOf('srv', 's:a')).toBe('s:a');
  expect(renamed.originalOf('srv', 's:c')).toBe('s:c');
});

it('starts over when something new is started under the current name', () => {
  const renamed = new RenamedTargets();
  renamed.record('srv', 's:a', 's:b');
  renamed.startedAs('srv', 's:a'); // a reconnect under the first name changes nothing
  expect(renamed.currentOf('srv', 's:a')).toBe('s:b');
  renamed.startedAs('srv', 's:b');
  renamed.record('srv', 's:b', 's:c');
  expect(renamed.originalOf('srv', 's:c')).toBe('s:b');
  expect(renamed.currentOf('srv', 's:b')).toBe('s:c');
  expect(renamed.currentOf('srv', 's:a')).toBe('s:a');
});
