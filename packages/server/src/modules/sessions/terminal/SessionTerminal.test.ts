// How the CLI is started on each kind of host, and that a failed start leaves no window.
import { describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../../shared/keyedMutex';
import type { Session } from '../Session';
import { SessionTerminal, type SessionTerminalDeps } from './SessionTerminal';

const ID = '11111111-2222-4333-8444-555555555555';
const session = {
  id: 7, projectId: 1, serverName: 'local', harnessSessionId: ID, cwd: '/work/it', configDir: '/cfg', model: 'opus[1m]',
  effort: 'high', permissionMode: 'default', title: null,
} as Session;
const server = { name: 'local', type: 'local' } as never;

function build(platform: 'linux' | 'win32') {
  const driver = {
    listWorkspacesStrict: vi.fn(async () => []),
    openWorkspace: vi.fn(async (_s: unknown, name: string, opts: { program?: unknown }) => (
      { ref: { kind: 'misao', workspace: name, window: 'w1' }, result: { code: 0, stdout: '', stderr: '' }, program: opts.program }
    )),
    resolvePane: vi.fn(async () => 'p1'),
    sendKeysToHandle: vi.fn(async (_s: unknown, _h: unknown, _keys: string[]) => {}),
    closeWindow: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
  };
  const windowRepo = { add: vi.fn(() => 3), update: vi.fn(), remove: vi.fn() };
  const terminal = new SessionTerminal({
    windowRepo, muxDriverRegistry: { resolve: () => driver }, serverRepo: { findByName: () => server },
    serverIsolationMutex: new KeyedMutex(), transportFactory: { hostProfileFor: () => ({ platform, arch: 'x64' }) },
    uiTokenEnv: () => ({}), claudeCommand: ['claude'], windowsChanged: () => {},
  } as unknown as SessionTerminalDeps);
  return { terminal, driver, windowRepo };
}

describe('opening a conversation in a terminal', () => {
  it('types the resume, with the chat\'s settings, into the shell of a POSIX host once the window is written down', async () => {
    const { terminal, driver, windowRepo } = build('linux');
    const opened = vi.fn(() => expect(driver.sendKeysToHandle).not.toHaveBeenCalled());
    await terminal.open(session, server, true, 'g2-chat-7-2', opened);
    expect(opened).toHaveBeenCalledWith(3);
    expect(windowRepo.update).toHaveBeenCalledWith(3, { labelSource: 'user' });
    expect(driver.sendKeysToHandle.mock.calls[0][2]).toEqual([
      `cd -- '/work/it' && CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION='false' CLAUDE_CONFIG_DIR='/cfg' claude --resume ${ID} --permission-mode default --model 'opus[1m]' --effort high`,
      'Enter',
    ]);
  });

  it('starts it as the first pane of the window on a Windows host, and types nothing', async () => {
    const { terminal, driver } = build('win32');
    await terminal.open({ ...session, cwd: 'C:\\work', permissionMode: 'bypassPermissions' }, server, false, 'g2-chat-7-2', () => {});
    expect(driver.openWorkspace.mock.calls[0][2].program).toMatchObject({
      argv: ['claude', '--session-id', ID, '--dangerously-skip-permissions', '--model', 'opus[1m]', '--effort', 'high'],
      cwd: 'C:\\work',
      env: expect.objectContaining({ CLAUDE_CONFIG_DIR: '/cfg' }),
    });
    expect(driver.sendKeysToHandle).not.toHaveBeenCalled();
  });

  it('names the window after the conversation, as a name that the pane\'s title does not replace', async () => {
    const { terminal, windowRepo } = build('linux');
    await terminal.open({ ...session, title: 'Fix the importer' }, server, true, 'g2-chat-7-2', () => {});
    expect(windowRepo.add).toHaveBeenCalledWith(expect.objectContaining({ label: 'Fix the importer' }));
    expect(windowRepo.update).toHaveBeenCalledWith(3, { labelSource: 'user' });
  });

  it('leaves no window when it cannot be started', async () => {
    const { terminal, driver, windowRepo } = build('linux');
    driver.sendKeysToHandle.mockRejectedValueOnce(new Error('gone'));
    await expect(terminal.open(session, server, true, 'g2-chat-7-2', () => {})).rejects.toThrow('gone');
    expect(driver.closeWindow).toHaveBeenCalled();
    expect(windowRepo.remove).toHaveBeenCalledWith(3);
  });
});
