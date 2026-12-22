import { expect, it } from 'vitest';
import { commandKeyLabel } from './platformKeys';

it('names the command key of the device', () => {
  expect(['MacIntel', 'iPad', 'Win32', 'Linux x86_64'].map((platform) => commandKeyLabel('A', platform))).toEqual(['⌘A', '⌘A', 'Ctrl+A', 'Ctrl+A']);
});
