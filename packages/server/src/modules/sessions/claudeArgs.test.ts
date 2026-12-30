// The bytes a start of Claude Code is made of. A runner that is already running goes on after an update of the hub only
// while these stay what they were.
import { describe, expect, it } from 'vitest';
import { appliedSettings } from './appliedSettings';
import { buildClaudeArgs, holdsMoreThanAllowed, launchSignature, withPermissionMode } from './claudeArgs';
import type { Session } from './Session';
import type { StartMode } from './startMode';

const session = (change: Partial<Session> = {}): Session => ({
  harnessSessionId: 'id-1', cwd: '/work', configDir: null, model: null, effort: null, permissionMode: 'bypassPermissions', forStep: false, noFileTools: false, ...change,
}) as Session;

const COMMON = [
  '-p', '--input-format', 'stream-json', '--output-format', 'stream-json', '--verbose', '--include-partial-messages',
  '--permission-prompt-tool', 'stdio',
];

const STARTS: [StartMode, string[]][] = [
  [{ kind: 'create' }, ['--session-id', 'id-1']],
  [{ kind: 'resume' }, ['--resume', 'id-1']],
  [{ kind: 'fork', from: 'id-0', at: 'entry-9' }, ['--resume', 'id-0', '--resume-session-at', 'entry-9', '--fork-session', '--session-id', 'id-1']],
];

describe('the arguments of one start', () => {
  for (const [start, conversation] of STARTS) {
    for (const permissionMode of ['bypassPermissions', 'default'] as const) {
      it(`${start.kind}, ${permissionMode}, without model and effort`, () => {
        expect(buildClaudeArgs(session({ permissionMode }), start, []))
          .toEqual([...COMMON, '--permission-mode', permissionMode, ...conversation]);
      });

      it(`${start.kind}, ${permissionMode}, with model and effort`, () => {
        expect(buildClaudeArgs(session({ permissionMode, model: 'opus', effort: 'high' }), start, []))
          .toEqual([...COMMON, '--permission-mode', permissionMode, ...conversation, '--model', 'opus', '--effort', 'high']);
      });
    }
  }

  it('names the allowed tools, and takes the question tool from a step', () => {
    expect(buildClaudeArgs(session({ forStep: true }), { kind: 'create' }, ['mcp__azito__a', 'mcp__azito__b'])).toEqual([
      ...COMMON, '--permission-mode', 'bypassPermissions', '--session-id', 'id-1',
      '--allowedTools', 'mcp__azito__a,mcp__azito__b', '--disallowed-tools', 'AskUserQuestion',
    ]);
  });
});

describe('the launch signature', () => {
  it('is written as it was', () => {
    expect(launchSignature(session())).toBe('[null,null,"bypassPermissions","/work",null]');
    expect(launchSignature(session({ model: 'opus', effort: 'high', permissionMode: 'default', configDir: '/conf' })))
      .toBe('["opus","high","default","/work","/conf"]');
  });

  it('changes only its permission mode, and is read back', () => {
    const changed = withPermissionMode('["opus","high","default","/work","/conf"]', 'bypassPermissions');
    expect(changed).toBe('["opus","high","bypassPermissions","/work","/conf"]');
    expect(appliedSettings(changed)).toEqual({ model: 'opus', effort: 'high', permissionMode: 'bypassPermissions' });
  });
});

describe('a step that is not to change files', () => {
  const readOnly = session({ forStep: true, noFileTools: true });

  it('is not given the tools that write files, and keeps the shell', () => {
    const args = buildClaudeArgs(readOnly, { kind: 'create' }, []);
    expect(args.slice(-2)).toEqual(['--disallowed-tools', 'AskUserQuestion,Edit,Write,NotebookEdit']);
  });

  it('keeps the mark through a change of the permission mode', () => {
    expect(withPermissionMode(launchSignature(readOnly), 'default')).toBe(launchSignature({ ...readOnly, permissionMode: 'default' }));
  });

  it('does not go on with a claude that has the tools; one that lacks them for a step that writes is only out of date', () => {
    const writing = session({ forStep: true });
    expect(holdsMoreThanAllowed(readOnly, launchSignature(writing))).toBe(true);
    expect(holdsMoreThanAllowed(readOnly, launchSignature(readOnly))).toBe(false);
    expect(holdsMoreThanAllowed(writing, launchSignature(readOnly))).toBe(false);
    expect(launchSignature(writing)).not.toBe(launchSignature(readOnly));
  });
});
