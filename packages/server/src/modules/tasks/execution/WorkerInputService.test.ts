import { runOf } from '../testing/runKeyedTaskRepo';
import { describe, it, expect, vi } from 'vitest';
import { asPaneHandle } from '@azito/shared';
import { WorkerInputService, WorkerNotRunningError } from './WorkerInputService';
import { SupervisorCommandError } from '../../supervisors/SupervisorRegistry';
import type { ServerConfig } from '../../servers/Server';

function makeServer(overrides: Partial<ServerConfig> = {}): ServerConfig {
  return {
    name: 'local-server',
    type: 'local',
    host: null,
    agentPort: null,
    agentToken: null,
    agentVersion: null,
    sshHost: null,
    sshHostFingerprint: null,
  defaultMux: 'tmux' as const, muxRuntime: 'system',
    createdAt: '2026-01-01T00:00:00Z',
    ...overrides,
  } as ServerConfig;
}

function makeHarness(sendCommandImpl?: () => Promise<void>) {
  const mockDriver = {
    sendKeysToHandle: vi.fn(async () => {}),
    // Default: a live worker in the foreground, so the dead-worker shell
    // guard on the supervised sendPrompt fallback path stays out of the way.
    paneCommandByHandle: vi.fn(async (): Promise<string | null> => 'claude'),
  };
  const muxDriverRegistry = {
    resolve: vi.fn(() => mockDriver),
  };
  const registry = {
    isConnected: vi.fn(() => true),
    isBoundConnected: vi.fn(() => true),
    sendCommand: vi.fn(sendCommandImpl ?? (async () => {})),
  };
  const appendLog = vi.fn();
  const service = new WorkerInputService(muxDriverRegistry as any, registry as any, appendLog);
  return { service, mockDriver, muxDriverRegistry, registry, appendLog };
}

const server = makeServer();
const target = asPaneHandle('azito:1.1');

// Issue #28 third-party review, Important finding (fix 2): task input
// (prompt injection / key sends) must gate on isBoundConnected, not
// isConnected — an unbound (unverified) connection must never receive it.
describe('WorkerInputService — bound gate (Issue #28 third-party review, Important)', () => {
  it('sendPrompt falls back to tmux.sendKeysToHandle when the connection is live but unbound, without calling sendCommand', async () => {
    const { service, mockDriver, registry, appendLog } = makeHarness();
    registry.isConnected.mockReturnValue(true);
    registry.isBoundConnected.mockReturnValue(false);

    await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

    expect(registry.sendCommand).not.toHaveBeenCalled();
    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['hello worker', 'Enter']);
    expect(appendLog).not.toHaveBeenCalled();
  });

  it('sendKeys falls back to tmux.sendKeysToHandle when the connection is live but unbound, without calling sendCommand', async () => {
    const { service, mockDriver, registry } = makeHarness();
    registry.isConnected.mockReturnValue(true);
    registry.isBoundConnected.mockReturnValue(false);

    await service.sendKeys(server, target, ['y', 'Enter'], { run: runOf(1), unitId: 2 });

    expect(registry.sendCommand).not.toHaveBeenCalled();
    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['y', 'Enter']);
  });

  it('sendPrompt routes to registry.sendCommand when bound', async () => {
    const { service, mockDriver, registry } = makeHarness();
    registry.isConnected.mockReturnValue(true);
    registry.isBoundConnected.mockReturnValue(true);

    await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

    expect(registry.sendCommand).toHaveBeenCalledWith('local-server', target, {
      type: 'inject_prompt',
      text: 'hello worker',
      submit: true,
    });
    expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
  });
});

describe('WorkerInputService.sendPrompt', () => {
  it('routes to registry.sendCommand (inject_prompt) when supervisor is connected', async () => {
    const { service, mockDriver, registry, appendLog } = makeHarness();

    await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

    expect(registry.sendCommand).toHaveBeenCalledWith('local-server', target, {
      type: 'inject_prompt',
      text: 'hello worker',
      submit: true,
    });
    expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
    expect(appendLog).not.toHaveBeenCalled();
  });

  it('falls back to tmux.sendKeysToHandle (with a fallback log) when supervisor is not connected', async () => {
    const { service, mockDriver, registry, appendLog } = makeHarness();
    registry.isBoundConnected.mockReturnValue(false);

    await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

    expect(registry.sendCommand).not.toHaveBeenCalled();
    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['hello worker', 'Enter']);
    expect(appendLog).not.toHaveBeenCalled();
  });

  it('falls back to tmux.sendKeysToHandle (with a fallback log) when sendCommand rejects with reason "not_sent" (never left the hub)', async () => {
    const { service, mockDriver, appendLog } = makeHarness(async () => {
      throw new SupervisorCommandError('supervisor not connected: local-server::azito:1.1', 'not_sent');
    });

    await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['hello worker', 'Enter']);
    expect(appendLog).toHaveBeenCalledWith(runOf(1), 2, 'command', expect.objectContaining({
      type: 'supervisor_inject_fallback',
      reason: 'supervisor not connected: local-server::azito:1.1',
    }));
  });

  it('does NOT fall back to tmux (avoids double-injection) when sendCommand rejects with reason "ack_timeout" — logs an ambiguous-timeout marker instead', async () => {
    const { service, mockDriver, appendLog } = makeHarness(async () => {
      throw new SupervisorCommandError('ack timeout: local-server::azito:1.1', 'ack_timeout');
    });

    await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

    expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
    expect(appendLog).toHaveBeenCalledWith(runOf(1), 2, 'command', expect.objectContaining({
      type: 'supervisor_inject_ambiguous_timeout',
      reason: 'ack timeout: local-server::azito:1.1',
    }));
  });

  it('falls back when sendCommand rejects with a plain (non-SupervisorCommandError) error, same as "not_sent"', async () => {
    const { service, mockDriver, appendLog } = makeHarness(async () => { throw new Error('socket write failed'); });

    await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['hello worker', 'Enter']);
    expect(appendLog).toHaveBeenCalledWith(runOf(1), 2, 'command', expect.objectContaining({
      type: 'supervisor_inject_fallback',
      reason: 'socket write failed',
    }));
  });

  it('goes straight to tmux.sendKeysToHandle when supervisor is not connected', async () => {
    const { service, mockDriver, registry, appendLog } = makeHarness();
    registry.isBoundConnected.mockReturnValue(false);

    await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

    expect(registry.sendCommand).not.toHaveBeenCalled();
    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['hello worker', 'Enter']);
    expect(appendLog).not.toHaveBeenCalled();
  });

  it('omits the fallback log when no ctx is supplied', async () => {
    const { service, appendLog, registry } = makeHarness();
    registry.isBoundConnected.mockReturnValue(false);

    await service.sendPrompt(server, target, 'hello worker');

    expect(appendLog).not.toHaveBeenCalled();
  });

  describe('dead-worker shell guard (Issue #421: unified guard for both supervisor-fallback and no-supervisor paths)', () => {
    it('throws WorkerNotRunningError when supervisor sendCommand fails and pane foreground is a bare shell', async () => {
      const { service, mockDriver, appendLog } = makeHarness(async () => {
        throw new SupervisorCommandError('supervisor not connected: local-server::azito:1.1', 'not_sent');
      });
      mockDriver.paneCommandByHandle.mockResolvedValue('bash');

      await expect(service.sendPrompt(server, target, 'line1\nazitoctl complete --turn 99', { run: runOf(1), unitId: 2 }))
        .rejects.toThrow(WorkerNotRunningError);

      expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
      expect(appendLog).toHaveBeenCalledWith(runOf(1), 2, 'command', expect.objectContaining({
        type: 'send_aborted_dead_worker',
        foreground: 'bash',
      }));
    });

    it('proceeds with the tmux fallback injection when the pane foreground is a live worker (claude)', async () => {
      const { service, mockDriver } = makeHarness(async () => {
        throw new SupervisorCommandError('supervisor not connected: local-server::azito:1.1', 'not_sent');
      });
      mockDriver.paneCommandByHandle.mockResolvedValue('claude');

      await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

      expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['hello worker', 'Enter']);
    });

    it('proceeds with the injection when the foreground command cannot be determined (null) — a tmux error must not silently kill a healthy task', async () => {
      const { service, mockDriver, appendLog } = makeHarness(async () => {
        throw new SupervisorCommandError('supervisor not connected: local-server::azito:1.1', 'not_sent');
      });
      mockDriver.paneCommandByHandle.mockResolvedValue(null);

      await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

      expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['hello worker', 'Enter']);
      expect(appendLog).not.toHaveBeenCalledWith(runOf(1), 2, 'command', expect.objectContaining({
        type: 'send_aborted_dead_worker',
      }));
    });

    it('also guards the sendCommand-rejection (not_sent) fallback branch', async () => {
      const { service, mockDriver, appendLog } = makeHarness(async () => {
        throw new SupervisorCommandError('failed to send command: local-server::azito:1.1', 'not_sent');
      });
      mockDriver.paneCommandByHandle.mockResolvedValue('zsh');

      await expect(service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 }))
        .rejects.toThrow(WorkerNotRunningError);

      expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
      expect(appendLog).toHaveBeenCalledWith(runOf(1), 2, 'command', expect.objectContaining({
        type: 'send_aborted_dead_worker',
        foreground: 'zsh',
      }));
    });

    it('throws WorkerNotRunningError when supervisor is not connected and foreground is a shell', async () => {
      const { service, mockDriver, registry } = makeHarness();
      registry.isBoundConnected.mockReturnValue(false);
      mockDriver.paneCommandByHandle.mockResolvedValue('bash');

      await expect(service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 }))
        .rejects.toThrow(WorkerNotRunningError);

      expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
    });

    it.each(['cmd.exe', 'powershell.exe', 'pwsh.exe'])('also treats the Windows shell %s as a dead worker', async (shell) => {
      const { service, mockDriver, registry } = makeHarness();
      registry.isBoundConnected.mockReturnValue(false);
      mockDriver.paneCommandByHandle.mockResolvedValue(shell);

      await expect(service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 }))
        .rejects.toThrow(WorkerNotRunningError);

      expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
    });

    it('does not run the guard on sendKeys (y/Enter is harmless in a shell) — autoConfirm keeps its exact previous behavior', async () => {
      const { service, mockDriver, registry } = makeHarness();
      registry.isBoundConnected.mockReturnValue(false);
      mockDriver.paneCommandByHandle.mockResolvedValue('bash');

      await service.sendKeys(server, target, ['y', 'Enter'], { run: runOf(1), unitId: 2 });

      expect(mockDriver.paneCommandByHandle).not.toHaveBeenCalled();
      expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['y', 'Enter']);
    });

    it('paneCommandByHandle is called only once even when supervisor sendCommand fails (no redundant tmux query)', async () => {
      const { service, mockDriver } = makeHarness(async () => {
        throw new SupervisorCommandError('supervisor not connected: local-server::azito:1.1', 'not_sent');
      });
      mockDriver.paneCommandByHandle.mockResolvedValue('claude');

      await service.sendPrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });

      expect(mockDriver.paneCommandByHandle).toHaveBeenCalledTimes(1);
    });
  });
});


describe('WorkerInputService.sendKeys', () => {
  it('routes to registry.sendCommand (send_keys) when supervisor is connected', async () => {
    const { service, mockDriver, registry } = makeHarness();

    await service.sendKeys(server, target, ['y', 'Enter'], { run: runOf(1), unitId: 2 });

    expect(registry.sendCommand).toHaveBeenCalledWith('local-server', target, { type: 'send_keys', keys: ['y', 'Enter'] });
    expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
  });

  it('falls back to tmux.sendKeysToHandle when not connected, matching the pre-existing autoConfirm call shape', async () => {
    const { service, mockDriver, registry } = makeHarness();
    registry.isBoundConnected.mockReturnValue(false);

    await service.sendKeys(server, target, ['y', 'Enter'], { run: runOf(1), unitId: 2 });

    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['y', 'Enter']);
  });

  it('falls back to tmux.sendKeysToHandle when sendCommand rejects with reason "not_sent"', async () => {
    const { service, mockDriver, appendLog } = makeHarness(async () => {
      throw new SupervisorCommandError('failed to send command: local-server::azito:1.1', 'not_sent');
    });

    await service.sendKeys(server, target, ['y', 'Enter'], { run: runOf(1), unitId: 2 });

    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(server, target, ['y', 'Enter']);
    expect(appendLog).toHaveBeenCalledWith(runOf(1), 2, 'command', expect.objectContaining({ type: 'supervisor_inject_fallback' }));
  });

  it('does NOT fall back to tmux when sendCommand rejects with reason "ack_timeout"', async () => {
    const { service, mockDriver, appendLog } = makeHarness(async () => {
      throw new SupervisorCommandError('ack timeout: local-server::azito:1.1', 'ack_timeout');
    });

    await service.sendKeys(server, target, ['y', 'Enter'], { run: runOf(1), unitId: 2 });

    expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
    expect(appendLog).toHaveBeenCalledWith(runOf(1), 2, 'command', expect.objectContaining({ type: 'supervisor_inject_ambiguous_timeout' }));
  });

  it('goes straight to tmux.sendKeysToHandle when supervisor is not connected (regardless of server type)', async () => {
    const { service, mockDriver, registry, appendLog } = makeHarness();
    registry.isBoundConnected.mockReturnValue(false);
    const agentServer = makeServer({ name: 'agent-server', type: 'agent' });

    await service.sendKeys(agentServer, target, ['y', 'Enter'], { run: runOf(1), unitId: 2 });

    expect(registry.sendCommand).not.toHaveBeenCalled();
    expect(mockDriver.sendKeysToHandle).toHaveBeenCalledWith(agentServer, target, ['y', 'Enter']);
    expect(appendLog).not.toHaveBeenCalled();
  });
});

describe('WorkerInputService.typePrompt / submitPrompt — text and Enter are separate keys (#532)', () => {
  it('types the text without Enter, and the Enter is a call of its own (keys that arrive together are a paste to codex)', async () => {
    const { service, mockDriver, registry } = makeHarness();
    registry.isBoundConnected.mockReturnValue(false);
    await service.typePrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });
    expect(mockDriver.sendKeysToHandle.mock.calls).toEqual([[server, target, ['hello worker']]]);
    await service.submitPrompt(server, target);
    expect(mockDriver.sendKeysToHandle.mock.calls[1]).toEqual([server, target, ['Enter']]);
  });

  it('types nothing into a pane at a bare shell', async () => {
    const { service, mockDriver, appendLog, registry } = makeHarness();
    registry.isBoundConnected.mockReturnValue(false);
    mockDriver.paneCommandByHandle.mockResolvedValue('bash');
    await expect(service.typePrompt(server, target, 'line1\nazitoctl complete --turn 99', { run: runOf(1), unitId: 2 })).rejects.toBeInstanceOf(WorkerNotRunningError);
    expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
    expect(appendLog).toHaveBeenCalledWith(runOf(1), 2, 'command', { type: 'send_aborted_dead_worker', foreground: 'bash' });
  });

  it('under a bound supervisor the text is pasted without a submit, and the Enter is a key command of its own', async () => {
    const { service, mockDriver, registry } = makeHarness();
    registry.isBoundConnected.mockReturnValue(true);
    await service.typePrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });
    await service.submitPrompt(server, target, { run: runOf(1), unitId: 2 });
    expect(registry.sendCommand.mock.calls.map((c: unknown[]) => c[2])).toEqual([
      { type: 'inject_prompt', text: 'hello worker', submit: false },
      { type: 'send_keys', keys: ['Enter'] },
    ]);
    expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
  });

  it('falls back to keys when the supervisor fails, as the combined send does, and still refuses a bare shell', async () => {
    const { service, mockDriver, registry } = makeHarness(async () => { throw new Error('supervisor gone'); });
    registry.isBoundConnected.mockReturnValue(true);
    await service.typePrompt(server, target, 'hello worker', { run: runOf(1), unitId: 2 });
    expect(mockDriver.sendKeysToHandle.mock.calls).toEqual([[server, target, ['hello worker']]]);
    mockDriver.sendKeysToHandle.mockClear();
    mockDriver.paneCommandByHandle.mockResolvedValue('bash');
    await expect(service.typePrompt(server, target, 'x', { run: runOf(1), unitId: 2 })).rejects.toBeInstanceOf(WorkerNotRunningError);
    expect(mockDriver.sendKeysToHandle).not.toHaveBeenCalled();
  });

  it('clears the input line with Ctrl+U straight to the pane, not through the supervisor (its key names do not have it)', async () => {
    const { service, mockDriver, registry } = makeHarness();
    registry.isBoundConnected.mockReturnValue(true);
    await service.clearInputLine(server, target);
    expect(mockDriver.sendKeysToHandle.mock.calls).toEqual([[server, target, ['C-u']]]);
    expect(registry.sendCommand).not.toHaveBeenCalled();
  });
});
