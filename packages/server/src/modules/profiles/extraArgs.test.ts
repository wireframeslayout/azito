import { describe, expect, it } from 'vitest';
import { checkExtraArgs, MAX_EXTRA_ARG_LENGTH, MAX_EXTRA_ARGS } from './extraArgs';
import type { ExecutionHarness } from './ExecutionProfile';

const CLAUDE_LONG = [
  '--print',
  '--input-format',
  '--output-format',
  '--resume',
  '--continue',
  '--session-id',
  '--fork-session',
  '--resume-session-at',
  '--permission-prompt-tool',
  '--permission-mode',
  '--dangerously-skip-permissions',
  '--allowedTools',
  '--allowed-tools',
  '--disallowedTools',
  '--disallowed-tools',
  '--tools',
  '--allow-dangerously-skip-permissions',
  '--permission-prompts',
  '--mcp-config',
  '--strict-mcp-config',
  '--bg',
  '--background',
  '--cloud',
  '--desktop',
  '--teleport',
  '--remote-control',
  '--from-pr',
  '--tmux',
  '--worktree',
  '--no-session-persistence',
  '--replay-user-messages',
  '--json-schema',
  '--help',
  '--version',
  '--model',
  '--effort',
  '--verbose',
  '--include-partial-messages',
];
const CLAUDE_SHORT = ['-p', '-r', '-c', '-w', '-h', '-v'];
const CODEX_LONG = [
  '--json',
  '--model',
  '--sandbox',
  '--dangerously-bypass-approvals-and-sandbox',
  '--yolo',
  '--ask-for-approval',
  '--approve-for-me',
  '--worktree',
  '--remote',
  '--cd',
  '--output-last-message',
  '--help',
  '--version',
];
const CODEX_SHORT = ['-m', '-s', '-C', '-o', '-a', '-h', '-V'];
const CODEX_WORDS = ['resume', 'exec', 'e', 'review', 'fork', 'cloud', 'mcp', 'login', 'logout', 'apply'];

const CODEX_CONFIG_KEYS = [
  'model',
  'model_provider',
  'model_reasoning_effort',
  'sandbox_mode',
  'approval_policy',
  'mcp_servers',
  'mcp_servers.foo.command',
  'sandbox_workspace_write',
  'sandbox_workspace_write.network_access',
];

describe('checkExtraArgs', () => {
  it('allows ordinary options for both harnesses', () => {
    for (const harness of ['claude', 'codex'] as ExecutionHarness[]) {
      expect(checkExtraArgs(harness, [])).toBeNull();
      expect(checkExtraArgs(harness, ['--settings', '/path/file.json', '--add-dir', '/tmp', 'two words', '-x'])).toBeNull();
    }
    expect(checkExtraArgs('claude', ['-mfoo'])).toBeNull();
  });

  it.each(CLAUDE_LONG)('refuses claude %s exactly and with a value, naming only the option', (name) => {
    expect(checkExtraArgs('claude', [name])).toMatchObject({ argument: name });
    const withValue = checkExtraArgs('claude', [`${name}=secret-value`]);
    expect(withValue).toMatchObject({ argument: name });
    expect(JSON.stringify(withValue)).not.toContain('secret-value');
    expect(withValue?.reason).toBeTruthy();
  });

  it.each(CLAUDE_SHORT)('refuses claude %s exactly and attached, naming only the option', (name) => {
    expect(checkExtraArgs('claude', [name])).toMatchObject({ argument: name });
    const attached = checkExtraArgs('claude', [`${name}secret-value`]);
    expect(attached).toMatchObject({ argument: name });
    expect(JSON.stringify(attached)).not.toContain('secret-value');
  });

  it.each(CODEX_LONG)('refuses codex %s exactly and with a value, naming only the option', (name) => {
    expect(checkExtraArgs('codex', [name])).toMatchObject({ argument: name });
    const withValue = checkExtraArgs('codex', [`${name}=secret-value`]);
    expect(withValue).toMatchObject({ argument: name });
    expect(JSON.stringify(withValue)).not.toContain('secret-value');
  });

  it.each(CODEX_SHORT)('refuses codex %s exactly and attached, naming only the option', (name) => {
    expect(checkExtraArgs('codex', [name])).toMatchObject({ argument: name });
    const attached = checkExtraArgs('codex', [`${name}secret-value`]);
    expect(attached).toMatchObject({ argument: name });
    expect(JSON.stringify(attached)).not.toContain('secret-value');
  });

  it.each(CODEX_WORDS)('refuses the codex subcommand %s', (word) => {
    expect(checkExtraArgs('codex', [word])).toMatchObject({ argument: word });
  });

  it('does not apply one harness\'s forbidden options to the other', () => {
    expect(checkExtraArgs('claude', ['resume', 'exec', '--sandbox', '-s', '-C', '-o', '--json', '--yolo', '-a', '--config=model=x'])).toBeNull();
    expect(checkExtraArgs('codex', ['-p', '--print', '--allowedTools', '--continue', '--allowed-tools'])).toBeNull();
  });

  it('allows options whose names merely begin with a forbidden long option', () => {
    expect(checkExtraArgs('claude', ['--resume-later', '--models', '--efforts', '--toolset'])).toBeNull();
    expect(checkExtraArgs('codex', ['--json-output'])).toBeNull();
  });

  it.each(CODEX_CONFIG_KEYS)('refuses the forbidden codex config key %s in every form without quoting its value', (key) => {
    const forms = [
      [`-c${key}=secret-value`],
      ['-c', `${key}=secret-value`],
      [`--config=${key}=secret-value`],
      ['--config', `${key}=secret-value`],
    ];
    for (const args of forms) {
      const problem = checkExtraArgs('codex', args);
      expect(problem, args.join(' ')).toMatchObject({ argument: key });
      expect(problem?.reason).toBeTruthy();
      expect(JSON.stringify(problem)).not.toContain('secret-value');
    }
  });

  it('allows other codex -c keys and --profile / -p', () => {
    for (const args of [
      ['-cfoo=secret-value'],
      ['-c', 'foo=secret-value'],
      ['--config=foo=secret-value'],
      ['--config', 'foo=secret-value'],
      ['-c', 'review_model=secret-value'],
      ['-c'],
      ['-p', 'profile-name'],
      ['-pfoo'],
      ['--profile', 'profile-name'],
      ['--profile=profile-name'],
    ]) {
      expect(checkExtraArgs('codex', args), args.join(' ')).toBeNull();
    }
  });

  it('asks for --name=value when a value is taken for a forbidden option', () => {
    const problem = checkExtraArgs('claude', ['--append-system-prompt', '-really']);
    expect(problem).toMatchObject({ argument: '-r' });
    expect(problem?.reason).toContain('--名前=値');
    expect(problem?.reason).toContain('--name=value');
  });

  it.each(['~/secret-path', '~user/secret-path', '~'])('refuses the argument %s starting with ~ and asks for the full path', (arg) => {
    for (const harness of ['claude', 'codex'] as ExecutionHarness[]) {
      const problem = checkExtraArgs(harness, [arg]);
      expect(problem?.reason).toContain('full path');
      expect(problem?.reason).toContain('完全なパス');
      expect(problem).not.toHaveProperty('argument');
      expect(JSON.stringify(problem)).not.toContain('secret-path');
    }
  });

  it('limits the count to 32 arguments', () => {
    expect(checkExtraArgs('claude', Array.from({ length: MAX_EXTRA_ARGS }, (_, i) => `a${i}`))).toBeNull();
    const tooMany = Array.from({ length: MAX_EXTRA_ARGS + 1 }, (_, i) => `a${i}`);
    expect(checkExtraArgs('claude', tooMany)).toEqual({ reason: `At most ${MAX_EXTRA_ARGS} extra arguments are allowed` });
  });

  it('limits each argument to 1000 characters without quoting it', () => {
    expect(checkExtraArgs('claude', ['a'.repeat(MAX_EXTRA_ARG_LENGTH)])).toBeNull();
    const long = 'secret-' + 'a'.repeat(MAX_EXTRA_ARG_LENGTH);
    const problem = checkExtraArgs('claude', [long]);
    expect(problem).toEqual({ reason: `An extra argument must be at most ${MAX_EXTRA_ARG_LENGTH} characters` });
    expect(JSON.stringify(problem)).not.toContain('secret-');
  });

  it.each(['line1\nline2', 'line1\rline2', 'a\0b'])('refuses newline or NUL in an argument without quoting it (%j)', (arg) => {
    const problem = checkExtraArgs('claude', ['secret-' + arg]);
    expect(problem).toEqual({ reason: 'An extra argument must not contain a newline or NUL' });
    expect(JSON.stringify(problem)).not.toContain('secret-');
  });
});
