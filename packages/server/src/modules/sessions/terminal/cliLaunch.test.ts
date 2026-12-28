// Naming the default folder is not naming none: where nobody names one, the CLI and the chat's runner get no
// CLAUDE_CONFIG_DIR, and a CLI that would get one anyway is not opened.
import { describe, expect, it } from 'vitest';
import { buildClaudeEnv } from '../host/runnerEnv';
import type { Session } from '../Session';
import { buildCliLaunch } from './cliLaunch';

const session = { harnessSessionId: 'h', configDir: null, permissionMode: 'default', model: null, effort: null, messagingEnabled: false } as Session;
const launch = (folder: { named: string | null; inherited: string | null; asProgram: boolean }) => buildCliLaunch(session, true, ['claude'], null, folder);

describe('the configuration folder of a CLI', () => {
  it('is left unnamed, and taken from the shell, when nobody names one', () => {
    const made = launch({ named: null, inherited: null, asProgram: false });
    expect(made.env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
    expect(made.unsetEnv).toEqual(['CLAUDE_CONFIG_DIR']);
  });

  it('is the one an agent\'s environment names', () => {
    const made = launch({ named: '/srv/claude', inherited: null, asProgram: false });
    expect(made.env).toMatchObject({ CLAUDE_CONFIG_DIR: '/srv/claude' });
    expect(made.unsetEnv).toBeUndefined();
  });

  // A program started without a shell inherits what is there: it cannot be taken away.
  it('refuses a program that would inherit another one', () => {
    expect(() => launch({ named: null, inherited: 'D:\\claude', asProgram: true })).toThrow(expect.objectContaining({ code: 'config_dir_differs' }));
    expect(launch({ named: null, inherited: null, asProgram: true }).env).not.toHaveProperty('CLAUDE_CONFIG_DIR');
  });

  it('is not carried into the chat\'s claude from the environment it is started from', () => {
    expect(buildClaudeEnv('linux', { CLAUDE_CONFIG_DIR: '/elsewhere', HOME: '/h' }, null)).not.toHaveProperty('CLAUDE_CONFIG_DIR');
  });

  it('adds the messaging setting only when the conversation accepts notices', () => {
    const off = launch({ named: null, inherited: null, asProgram: false });
    expect(off.args.some((arg) => arg.text === '--settings')).toBe(false);
    const on = buildCliLaunch({ ...session, messagingEnabled: true }, true, ['claude'], null, { named: null, inherited: null, asProgram: false });
    expect(on.args.slice(-2)).toEqual([
      { text: '--settings', kind: 'flag' },
      { text: '{"crossSessionInbound":"accept"}', kind: 'value' },
    ]);
  });

  it.each(['--settings /tmp/s.json', '--settings=/tmp/s.json'])('does not add another --settings when the command already has one (%s)', (command) => {
    const on = buildCliLaunch({ ...session, messagingEnabled: true }, true, ['claude', ...command.split(' ')], null, { named: null, inherited: null, asProgram: false });
    expect(on.args.filter((arg) => arg.text === '--settings' || arg.text.startsWith('--settings='))).toHaveLength(1);
    expect(on.args.some((arg) => arg.text.includes('crossSessionInbound'))).toBe(false);
  });
});
