// How the CLI is started on each kind of host, and that a failed start leaves no window.
import { describe, expect, it, vi } from 'vitest';
import { KeyedMutex } from '../../../shared/keyedMutex';
import type { Session } from '../Session';
import { WindowLeftError } from './ISessionTerminal';
import { HubStoppingError, stopGate } from '../stopGate';
import { SessionTerminal, type SessionTerminalDeps } from './SessionTerminal';

const ID = '11111111-2222-4333-8444-555555555555';
const session = {
  id: 7, projectId: 1, serverName: 'local', harnessSessionId: ID, cwd: '/work/it', configDir: '/cfg', model: 'opus[1m]',
  effort: 'high', permissionMode: 'default', title: null, harness: 'claude',
} as Session;
const server = { name: 'local', type: 'local', defaultMux: 'tmux' } as never;

function build(
  platform: 'linux' | 'win32', serverInUse: unknown = server, stopped: () => boolean = () => false,
  uiTokenEnv: () => Record<string, string> = () => ({}),
) {
  const driver = {
    listWorkspacesStrict: vi.fn(async () => []),
    openWorkspace: vi.fn(async (_s: unknown, name: string, opts: { program?: unknown }) => (
      { ref: { kind: 'misao', workspace: name, window: 'w1' }, result: { code: 0, stdout: '', stderr: '' }, program: opts.program }
    )),
    resolvePane: vi.fn(async () => 'p1'),
    paneCommandByHandle: vi.fn(async () => 'zsh'),
    sendKeysToHandle: vi.fn(async (_s: unknown, _h: unknown, _keys: string[]) => {}),
    closeWindow: vi.fn(async () => ({ code: 0, stdout: '', stderr: '' })),
    windowExists: vi.fn(async () => false),
  };
  const windowRepo = { add: vi.fn(() => 3), update: vi.fn(), remove: vi.fn() };
  const trustFolder = vi.fn(async (_server: unknown, _folder: string, _configDir: string | null) => ({ action: 'registered' as const }));
  const warn = vi.fn();
  const terminal = new SessionTerminal({
    trustFolder: (_terminal: unknown, ...args: Parameters<typeof trustFolder>) => trustFolder(...args), windowRepo, muxDriverRegistry: { resolve: () => driver }, serverRepo: { findByName: (name: string) => (name === 'local' ? serverInUse : null) },
    serverIsolationMutex: new KeyedMutex(), transportFactory: { hostProfileFor: () => ({ platform, arch: 'x64' }) },
    uiTokenEnv, claudeCommand: ['claude'], claudeFolder: async () => ({ folder: '/home/u/.claude', named: null, inherited: null, asProgram: platform === 'win32' }), cliTools: () => ({ configFile: '/data/it/cli-mcp.json', allowedTools: ['a', 'b'], env: { NO_PROXY: '127.0.0.1', no_proxy: '127.0.0.1' } }), windowsChanged: () => {}, warn,
  } as unknown as SessionTerminalDeps, stopGate(stopped));
  return { terminal, driver, windowRepo, trustFolder, warn };
}

describe('opening a conversation in a terminal', () => {
  it('takes the shell\'s CLAUDE_CONFIG_DIR away, and names none, for a conversation that has none', async () => {
    const { terminal, driver } = build('linux');
    await terminal.open({ ...session, configDir: null }, server, true, 'g2-chat-7-2', () => {});
    const [line] = driver.sendKeysToHandle.mock.calls[0][2];
    // The shell's one is taken away, and what keeps the hub out of a proxy and the tools' file are still given.
    expect(line).toBe(`cd -- '/work/it' && (unset CLAUDE_CONFIG_DIR; CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION='false' NO_PROXY='127.0.0.1' no_proxy='127.0.0.1' claude --resume ${ID} --permission-mode default --model 'opus[1m]' --effort high --mcp-config '/data/it/cli-mcp.json' --allowedTools 'a,b')`);
  });

  it('types the resume, with the chat\'s settings, into the shell of a POSIX host once the window is written down', async () => {
    const { terminal, driver, windowRepo } = build('linux');
    const opened = vi.fn(() => expect(driver.sendKeysToHandle).not.toHaveBeenCalled());
    await terminal.open(session, server, true, 'g2-chat-7-2', opened);
    expect(opened).toHaveBeenCalledWith(3);
    expect(windowRepo.update).toHaveBeenCalledWith(3, { labelSource: 'user' });
    expect(driver.sendKeysToHandle.mock.calls[0][2]).toEqual([
      `cd -- '/work/it' && CLAUDE_CODE_ENABLE_PROMPT_SUGGESTION='false' CLAUDE_CONFIG_DIR='/cfg' NO_PROXY='127.0.0.1' no_proxy='127.0.0.1' claude --resume ${ID} --permission-mode default --model 'opus[1m]' --effort high --mcp-config '/data/it/cli-mcp.json' --allowedTools 'a,b'`,
      'Enter',
    ]);
  });

  it('starts it as the first pane of the window on a Windows host, and types nothing', async () => {
    const { terminal, driver } = build('win32');
    await terminal.open({ ...session, cwd: 'C:\\work', permissionMode: 'bypassPermissions' }, server, false, 'g2-chat-7-2', () => {});
    expect(driver.openWorkspace.mock.calls[0][2].program).toMatchObject({
      argv: ['claude', '--session-id', ID, '--dangerously-skip-permissions', '--model', 'opus[1m]', '--effort', 'high', '--mcp-config', '/data/it/cli-mcp.json', '--allowedTools', 'a,b'],
      cwd: 'C:\\work',
      env: expect.objectContaining({ CLAUDE_CONFIG_DIR: '/cfg' }),
    });
    expect(driver.sendKeysToHandle).not.toHaveBeenCalled();
  });

  it('opens the CLI on Windows even when messaging is on, without the terminal messaging setting', async () => {
    const { terminal, driver } = build('win32');
    await terminal.open({ ...session, cwd: 'C:\\work', permissionMode: 'bypassPermissions', messagingEnabled: true }, server, false, 'g2-chat-7-2', () => {});
    const program = driver.openWorkspace.mock.calls[0][2].program as { argv: string[] };
    expect(program.argv).not.toContain('--settings');
    expect(program.argv.join(' ')).not.toContain('crossSessionInbound');
    expect(driver.sendKeysToHandle).not.toHaveBeenCalled();
  });

  describe('a step\'s conversation is given no key to the hub', () => {
    const token = () => ({ AZITO_UI_TOKEN: 'the-token' });
    const blank = { AZITO_UI_TOKEN: '', AZITO_AGENT_TOKEN: '', AZITO_COMMIT_TRACKED_ONLY: '1' };

    it('in a window it is typed into: the window\'s environment and the line', async () => {
      const { terminal, driver } = build('linux', server, () => false, token);
      await terminal.open({ ...session, forStep: true }, server, true, 'g2-chat-7-2', () => {});
      expect(driver.openWorkspace.mock.calls[0][2]).toMatchObject({ extraEnv: blank });
      expect(driver.sendKeysToHandle.mock.calls[0][2][0]).toContain("AZITO_UI_TOKEN='' AZITO_AGENT_TOKEN='' AZITO_COMMIT_TRACKED_ONLY='1' claude --resume");
    });

    it('in a window it is the program of: the window\'s environment and the program\'s', async () => {
      const { terminal, driver } = build('win32', server, () => false, token);
      await terminal.open({ ...session, cwd: 'C:\\work', permissionMode: 'bypassPermissions', forStep: true }, server, false, 'g2-chat-7-2', () => {});
      expect(driver.openWorkspace.mock.calls[0][2]).toMatchObject({ extraEnv: blank, program: { env: blank } });
    });

    it('unlike any other conversation', async () => {
      const { terminal, driver } = build('linux', server, () => false, token);
      await terminal.open(session, server, true, 'g2-chat-7-2', () => {});
      expect(driver.openWorkspace.mock.calls[0][2]).toMatchObject({ extraEnv: token() });
      expect(driver.sendKeysToHandle.mock.calls[0][2][0]).not.toContain('AZITO_UI_TOKEN');
    });
  });

  it('adds the messaging setting to a CLI opened on the hub\'s Linux machine when messaging is on', async () => {
    const { terminal, driver } = build('linux');
    await terminal.open({ ...session, messagingEnabled: true }, server, true, 'g2-chat-7-2', () => {});
    const [line] = driver.sendKeysToHandle.mock.calls[0][2];
    expect(line).toContain("--settings '{\"crossSessionInbound\":\"accept\"}'");
  });

  it('names the window after the conversation, as a name that the pane\'s title does not replace', async () => {
    const { terminal, windowRepo } = build('linux');
    await terminal.open({ ...session, title: 'Fix the importer' }, server, true, 'g2-chat-7-2', () => {});
    expect(windowRepo.add).toHaveBeenCalledWith(expect.objectContaining({ label: 'Fix the importer' }));
    expect(windowRepo.update).toHaveBeenCalledWith(3, { labelSource: 'user' });
  });

  it('makes the workspace in the mux the window goes to, although another mux has one of that name', async () => {
    const misao = { name: 'local', type: 'local', defaultMux: 'misao' };
    const { terminal, driver } = build('linux', misao);
    driver.listWorkspacesStrict.mockResolvedValue([{ name: 'g2-chat', kind: 'tmux', windows: [] }] as never);
    await terminal.open(session, misao as never, true, 'g2-chat-7-2', () => {});
    expect(driver.openWorkspace).toHaveBeenCalled();
  });

  it('answers the reason it could not be started, also when clearing up fails', async () => {
    const { terminal, driver, windowRepo } = build('linux');
    driver.sendKeysToHandle.mockRejectedValueOnce(new Error('gone'));
    driver.closeWindow.mockRejectedValueOnce(new Error('the mux does not answer'));
    await expect(terminal.open(session, server, true, 'g2-chat-7-2', () => {})).rejects.toThrow('gone');
    expect(windowRepo.remove).toHaveBeenCalledWith(3);
  });

  it('keeps the row of a window that is still there', async () => {
    const { terminal, driver, windowRepo } = build('linux');
    driver.sendKeysToHandle.mockRejectedValueOnce(new Error('gone'));
    driver.closeWindow.mockRejectedValueOnce(new Error('the mux does not answer'));
    driver.windowExists.mockResolvedValueOnce(true);
    await expect(terminal.open(session, server, true, 'g2-chat-7-2', () => {})).rejects.toBeInstanceOf(WindowLeftError);
    expect(windowRepo.remove).not.toHaveBeenCalled();
  });

  it('does not say a window is gone when the mux cannot be asked', async () => {
    const { terminal, driver, windowRepo } = build('linux');
    Object.assign(windowRepo, { findById: () => ({ id: 3, serverName: 'local', tmuxTarget: 'g2-chat:w', muxRef: { kind: 'tmux', workspace: 'g2-chat', window: 'w' }, sleeping: false }) });
    driver.windowExists.mockRejectedValueOnce(new Error('tmux list-panes failed: timed out'));
    await expect(terminal.exists(server, 3)).rejects.toThrow('timed out');
  });

  // The chat's `claude` asks nothing; the interactive one would ask again about a folder the person has already answered for.
  it.each(['/cfg', null])('has the folder accepted where the CLI will look, before it is started (CLAUDE_CONFIG_DIR %s)', async (configDir) => {
    const { terminal, driver, trustFolder } = build('linux');
    await terminal.open({ ...session, configDir }, server, true, 'g2-chat-7-2', () => {});
    expect(trustFolder.mock.calls).toEqual([[server, '/work/it', configDir]]);
    expect(trustFolder.mock.invocationCallOrder[0]).toBeLessThan(driver.sendKeysToHandle.mock.invocationCallOrder[0]);
  });

  it('opens all the same when the acceptance cannot be written, and says so', async () => {
    const { terminal, driver, trustFolder, warn } = build('linux');
    trustFolder.mockRejectedValueOnce(new Error('permission denied'));
    await terminal.open(session, server, true, 'g2-chat-7-2', () => {});
    expect(driver.sendKeysToHandle).toHaveBeenCalled();
    expect(warn).toHaveBeenCalledWith(expect.stringContaining('permission denied'));
  });

  it('leaves no window when it cannot be started', async () => {
    const { terminal, driver, windowRepo } = build('linux');
    driver.sendKeysToHandle.mockRejectedValueOnce(new Error('gone'));
    await expect(terminal.open(session, server, true, 'g2-chat-7-2', () => {})).rejects.toThrow('gone');
    expect(driver.closeWindow).toHaveBeenCalled();
    expect(windowRepo.remove).toHaveBeenCalledWith(3);
  });
});

// Everything a CLI is started with, to the character: the harness's part of the terminal changes none of it.
describe('what a terminal is given', () => {
  const full = { ...session, permissionMode: 'bypassPermissions', messagingEnabled: true } as Session;

  it.each([true, false])('is the same whole line on a POSIX host (resume %s)', async (resume) => {
    const { terminal, driver } = build('linux');
    await terminal.open(full, server, resume, 'g2-chat-7-2', () => {});
    expect(driver.sendKeysToHandle.mock.calls[0][2]).toMatchSnapshot();
  });

  it.each(['/cfg', null])('is the same whole program on a Windows host (CLAUDE_CONFIG_DIR %s)', async (configDir) => {
    const { terminal, driver } = build('win32');
    await terminal.open({ ...full, configDir, cwd: 'C:\\work' }, server, true, 'g2-chat-7-2', () => {});
    expect(driver.openWorkspace.mock.calls[0][2]).toMatchSnapshot();
  });
});

// The program runs from the moment the mux is asked: an answer that does not come does not say it was not started.
describe('a Windows host whose mux does not answer the making of the window', () => {
  const start = () => {
    const built = build('win32');
    built.driver.openWorkspace.mockRejectedValueOnce(new Error('connection lost'));
    const open = () => built.terminal.open(session, server, false, 'g2-chat-7-2', () => {});
    return { ...built, open };
  };
  const listed = (...names: string[]) => [{ name: 'g2-chat', windows: names.map((name) => ({ name })) }] as never;

  it('keeps it the conversation\'s when the window is there', async () => {
    const { driver, open } = start();
    driver.listWorkspacesStrict.mockResolvedValueOnce([]).mockResolvedValueOnce(listed('g2-chat-7-2'));
    await expect(open()).rejects.toBeInstanceOf(WindowLeftError);
  });

  it('keeps it the conversation\'s when that cannot be told', async () => {
    const { driver, open } = start();
    driver.listWorkspacesStrict.mockResolvedValueOnce([]).mockRejectedValueOnce(new Error('daemon_unreachable'));
    await expect(open()).rejects.toBeInstanceOf(WindowLeftError);
  });

  it('gives it up when no window of that name is there', async () => {
    const { driver, open } = start();
    driver.listWorkspacesStrict.mockResolvedValueOnce([]).mockResolvedValueOnce(listed('another'));
    await expect(open()).rejects.toThrow('connection lost');
  });

  it('gives it up when the making was never asked for', async () => {
    const { driver, terminal } = build('win32');
    driver.listWorkspacesStrict.mockRejectedValue(new Error('daemon_unreachable'));
    await expect(terminal.open(session, server, false, 'g2-chat-7-2', () => {})).rejects.toThrow('daemon_unreachable');
    expect(driver.openWorkspace).not.toHaveBeenCalled();
  });
});

// What the mux answers after the hub began to stop is not written down: the database may be closed, or be the next hub's.
describe('a hub that stops while the mux has not answered', () => {
  function stopping() {
    let stopped = false;
    const built = build('linux', server, () => stopped);
    /** The answer of `call` comes only after the stop. */
    const answeredAfterTheStop = <T>(call: { mockImplementationOnce(f: () => Promise<T>): unknown }, answer: () => T): void => {
      call.mockImplementationOnce(async () => {
        stopped = true;
        return answer();
      });
    };
    return { ...built, answeredAfterTheStop };
  }
  const misaoWindow = { ref: { kind: 'misao', workspace: 'g2-chat', window: 'w1' }, result: { code: 0, stdout: '', stderr: '' }, program: undefined };

  it('writes no window that was looked for', async () => {
    const { terminal, driver, windowRepo, answeredAfterTheStop } = stopping();
    answeredAfterTheStop(driver.listWorkspacesStrict, () => [{ name: 'g2-chat', windows: [{ name: 'g2-chat-7-2' }] }] as never);
    await expect(terminal.locate(session, server, 'g2-chat-7-2')).rejects.toBeInstanceOf(HubStoppingError);
    expect(windowRepo.add).not.toHaveBeenCalled();
  });

  it('writes no window that was made', async () => {
    const { terminal, driver, windowRepo, answeredAfterTheStop } = stopping();
    answeredAfterTheStop(driver.openWorkspace, () => misaoWindow);
    await expect(terminal.open(session, server, true, 'g2-chat-7-2', () => {})).rejects.toBeInstanceOf(HubStoppingError);
    expect(windowRepo.add).not.toHaveBeenCalled();
  });

  it.each(['the command is typed', 'the typing fails and the window is cleared away'])('leaves the row and the window as they are when the stop comes while %s', async (when) => {
    const { terminal, driver, windowRepo, answeredAfterTheStop } = stopping();
    if (when === 'the command is typed') {
      answeredAfterTheStop(driver.sendKeysToHandle, () => undefined);
    } else {
      driver.sendKeysToHandle.mockRejectedValueOnce(new Error('gone'));
      answeredAfterTheStop(driver.closeWindow, () => ({ code: 0, stdout: '', stderr: '' }));
    }
    await expect(terminal.open(session, server, true, 'g2-chat-7-2', () => {})).rejects.toBeInstanceOf(HubStoppingError);
    expect(windowRepo.remove).not.toHaveBeenCalled();
  });

  it('removes no row of a window it closed', async () => {
    const { terminal, driver, windowRepo, answeredAfterTheStop } = stopping();
    Object.assign(windowRepo, { findById: () => ({ id: 3, serverName: 'local', tmuxTarget: 'g2-chat:w', muxRef: { kind: 'tmux', workspace: 'g2-chat', window: 'w' } }) });
    answeredAfterTheStop(driver.closeWindow, () => ({ code: 0, stdout: '', stderr: '' }));
    await expect(terminal.close(server, 3)).rejects.toBeInstanceOf(HubStoppingError);
    expect(windowRepo.remove).not.toHaveBeenCalled();
  });
});
