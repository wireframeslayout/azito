import { describe, expect, it } from 'vitest';
import type { TranscriptSource } from '../transcripts/sources/TranscriptSource';
import { lastMessageOf } from './lastMessage';

const lastOf = (...texts: string[]): Promise<string | null> => lastMessageOf({
  readSession: async () => ({ entries: texts.map((text) => ({ type: 'user', blocks: [{ kind: 'text', text }] })) }),
} as unknown as TranscriptSource, 'c');

const command = '<command-name>/model</command-name>\n<command-message>model</command-message>\n<command-args></command-args>';

describe('the last thing the user typed', () => {
  it.each([
    ['a command and nothing else', command],
    ['what a command printed', '<bash-stdout>README.md</bash-stdout><bash-stderr></bash-stderr>'],
    ['an interruption', '[Request interrupted by user]'],
  ])('passes over %s', async (_name, text) => {
    expect(await lastOf('typed', text)).toBe('typed');
  });

  it('shows words written around a command, and a shell command as it was typed', async () => {
    expect(await lastOf(`${command} why?`)).toContain('why?');
    expect(await lastOf('<bash-input>ls</bash-input>')).toBe('! ls');
  });

  it('is told at once from a text with many command tags', async () => {
    const pasted = `${'<command-name>/x</command-name>\n'.repeat(120)}and then?`;
    const started = performance.now();
    expect(await lastOf(pasted)).not.toBeNull();
    expect(await lastOf('typed', '<command-name>'.repeat(5_000))).not.toBeNull();
    expect(performance.now() - started).toBeLessThan(1_000);
  });
});
