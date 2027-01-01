import { describe, expect, it, vi } from 'vitest';
import type { BlockedReason } from './ConfirmationGate';
import { ExecutionBlockedError } from './ExecutionBlockedError';
import { guardMuxClient } from './guardMuxClient';

function client() {
  const calls: string[] = [];
  const record = (name: string) => vi.fn(async (..._args: unknown[]) => { calls.push(name); });
  const raw = {
    createSession: record('createSession'),
    openWindow: record('openWindow'),
    openPaneInWindow: record('openPaneInWindow'),
    sendKeysToHandle: record('sendKeysToHandle'),
    pasteTextToHandle: record('pasteTextToHandle'),
    listAllPanes: record('listAllPanes'),
  };
  let reason: BlockedReason | null = 'upgrade_unconfirmed';
  return { calls, raw, guarded: guardMuxClient(raw, () => reason, () => {}), open: () => { reason = null; } };
}

describe('the mux clients while the gate is closed', () => {
  it('refuse to start a program or to type, whoever calls them', async () => {
    const { guarded, calls } = client();
    const refused = [
      guarded.createSession('server', 'name', { command: 'claude' }),
      guarded.openWindow('server', 'ws', 'w', { program: { argv: ['claude'] } }),
      guarded.openPaneInWindow('server', 'ref', { command: 'claude' }),
      guarded.sendKeysToHandle('server', '%1', ['Enter']),
      guarded.pasteTextToHandle('server', '%1', 'claude'),
    ];
    for (const call of refused) await expect(call).rejects.toBeInstanceOf(ExecutionBlockedError);
    expect(calls).toEqual([]);
  });

  it('still open empty shells and list, and do everything once open', async () => {
    const { guarded, calls, open } = client();
    await guarded.createSession('server', 'name');
    await guarded.openWindow('server', 'ws', 'w', { extraEnv: {} });
    await guarded.listAllPanes('server');
    open();
    await guarded.sendKeysToHandle('server', '%1', ['Enter']);
    expect(calls).toEqual(['createSession', 'openWindow', 'listAllPanes', 'sendKeysToHandle']);
  });
});
