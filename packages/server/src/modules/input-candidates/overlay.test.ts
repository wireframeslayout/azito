import { describe, expect, it } from 'vitest';
import { expandCommandOutput, overlaysFromChatCommands } from './overlay';
import type { ChatCommand } from '../chat-commands/ChatCommand';

const MODEL: ChatCommand = {
  name: 'model',
  description: 'switch model',
  agentTypes: ['claude'],
  type: 'select',
  options: [
    { value: 'sonnet', label: 'Sonnet', description: 'a model' },
    { value: 'opus', label: 'Opus' },
  ],
  output: '/model ${value}',
};

describe('expandCommandOutput', () => {
  it('replaces every ${value} with the chosen value', () => {
    expect(expandCommandOutput(MODEL, 'sonnet')).toBe('/model sonnet');
    expect(expandCommandOutput({ ...MODEL, output: 'a ${value} b ${value}' }, 'x')).toBe('a x b x');
  });

  it('uses /<name> <value> when output is omitted', () => {
    expect(expandCommandOutput({ ...MODEL, output: undefined }, 'sonnet')).toBe('/model sonnet');
  });

  it('keeps newlines and surrounding spaces as written', () => {
    expect(expandCommandOutput({ ...MODEL, output: '  /model\n${value}  ' }, 'opus')).toBe('  /model\nopus  ');
  });
});

describe('overlaysFromChatCommands', () => {
  it('carries the expanded insert of each option', () => {
    expect(overlaysFromChatCommands([MODEL], new Set())).toEqual([
      {
        name: 'model',
        description: 'switch model',
        options: [
          { value: 'sonnet', label: 'Sonnet', description: 'a model', insert: '/model sonnet' },
          { value: 'opus', label: 'Opus', insert: '/model opus' },
        ],
      },
    ]);
  });

  it('gives no options for a command without any, and uses the default output when omitted', () => {
    expect(overlaysFromChatCommands([{ name: 'compact', description: 'compact', agentTypes: ['claude'], type: 'text' }], new Set())).toEqual([
      { name: 'compact', description: 'compact' },
    ]);
    expect(overlaysFromChatCommands([{ ...MODEL, output: undefined }], new Set())[0].options?.[0].insert).toBe('/model sonnet');
    expect(overlaysFromChatCommands([MODEL], new Set(['model']))[0].userDefined).toBe(true);
  });
});
