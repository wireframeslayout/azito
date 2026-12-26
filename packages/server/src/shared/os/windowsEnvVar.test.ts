import { describe, expect, it } from 'vitest';
import { persistedWindowsEnv } from './windowsEnvVar';

const answer = (values: Record<string, string>) => async (spec: { args: readonly string[] }) => {
  const value = values[spec.args[1].split('\\')[0]];
  return value === undefined
    ? { exitCode: 1, signal: null, stdout: '', stderr: 'ERROR' }
    : { exitCode: 0, signal: null, stdout: `\r\n${spec.args[1]}\r\n    CLAUDE_CONFIG_DIR    REG_EXPAND_SZ    ${value}\r\n\r\n`, stderr: '' };
};

describe('persistedWindowsEnv', () => {
  it('reads the user\'s variable, then the machine\'s', async () => {
    await expect(persistedWindowsEnv(answer({ HKCU: 'D:\\my claude', HKLM: 'C:\\all' }), 'C:\\Windows', 'CLAUDE_CONFIG_DIR')).resolves.toBe('D:\\my claude');
    await expect(persistedWindowsEnv(answer({ HKLM: 'C:\\all' }), 'C:\\Windows', 'CLAUDE_CONFIG_DIR')).resolves.toBe('C:\\all');
  });

  it('is null when neither has it', async () => {
    await expect(persistedWindowsEnv(answer({}), 'C:\\Windows', 'CLAUDE_CONFIG_DIR')).resolves.toBeNull();
  });
});
