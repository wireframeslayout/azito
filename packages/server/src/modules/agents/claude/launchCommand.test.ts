import { describe, expect, it } from 'vitest';
import { launchArgv, renderLaunchLine } from '../WorkerLaunch';
import { posixDialect } from '../../../shared/os/shellDialect';
import { acceptsCrossSessionInbound, buildClaudeLaunch, CLAUDE_MESSAGING_SETTINGS, withClaudeMessagingSettings } from './launchCommand';

describe('buildClaudeLaunch messaging settings', () => {
  it('leaves the launch unchanged when messaging is off', () => {
    const before = buildClaudeLaunch({ model: 'sonnet', extraArgs: '--verbose' }, 'sid');
    const off = buildClaudeLaunch({ model: 'sonnet', extraArgs: '--verbose', messagingEnabled: false }, 'sid');
    expect(off).toEqual(before);
    expect(renderLaunchLine(off, posixDialect)).not.toContain('--settings');
  });

  it('adds --settings with crossSessionInbound accept when messaging is on', () => {
    const launch = buildClaudeLaunch({ messagingEnabled: true }, 'sid');
    expect(launch.args.slice(-2)).toEqual([{ text: '--settings', kind: 'flag' }, { text: CLAUDE_MESSAGING_SETTINGS, kind: 'value' }]);
    const line = renderLaunchLine(launch, posixDialect);
    expect(line).toContain(`--settings '{"crossSessionInbound":"accept"}'`);
  });

  it.each([['--settings /tmp/settings.json'], ['--settings=/tmp/settings.json']])('does not add its own setting when extraArgs already names one (%s)', (extraArgs) => {
    const launch = buildClaudeLaunch({ extraArgs, messagingEnabled: true }, null, false);
    expect(launchArgv(launch).filter((word) => word === '--settings' || word.startsWith('--settings='))).toHaveLength(1);
    expect(launchArgv(launch).join(' ')).toContain('/tmp/settings.json');
  });
});

describe('withClaudeMessagingSettings', () => {
  it('adds the same option to a command line when enabled', () => {
    expect(withClaudeMessagingSettings('claude --model \'opus\'', true)).toBe(`claude --model 'opus' --settings '{"crossSessionInbound":"accept"}'`);
  });

  it('leaves the command line alone when disabled or when --settings is already there', () => {
    expect(withClaudeMessagingSettings('claude', false)).toBe('claude');
    expect(withClaudeMessagingSettings('claude --settings /tmp/s.json', true)).toBe('claude --settings /tmp/s.json');
    expect(withClaudeMessagingSettings('claude --settings=/tmp/s.json', true)).toBe('claude --settings=/tmp/s.json');
    expect(withClaudeMessagingSettings("claude '--settings' /tmp/s.json", true)).toBe("claude '--settings' /tmp/s.json");
    expect(withClaudeMessagingSettings('claude "--settings" /tmp/s.json', true)).toBe('claude "--settings" /tmp/s.json');
  });
});

describe('acceptsCrossSessionInbound', () => {
  // What the launches add has to be what the delivery reads off the running process.
  it('recognises the arguments of a launch with messaging on', () => {
    expect(acceptsCrossSessionInbound(buildClaudeLaunch({ messagingEnabled: true }, 'sid').args.map((arg) => arg.text))).toBe(true);
    expect(acceptsCrossSessionInbound([`--settings=${CLAUDE_MESSAGING_SETTINGS}`])).toBe(true);
  });

  it.each([
    [['claude', '--resume', 'sid']],
    [['claude', '--settings']],
    [['claude', '--settings', '/tmp/settings.json']],
    [['claude', '--settings', 'null']],
    [['claude', '--settings', '{"crossSessionInbound":"ask"}']],
  ])('does not take %j to accept', (args) => {
    expect(acceptsCrossSessionInbound(args)).toBe(false);
  });
});
