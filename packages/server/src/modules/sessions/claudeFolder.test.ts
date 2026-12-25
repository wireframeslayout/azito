import { describe, expect, it } from 'vitest';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { agentClaudeConfigDir, claudeFolders } from './claudeFolder';

describe('the configuration folder an agent names', () => {
  // An agent of an earlier release has none of the conversation routes.
  it('is not asked of an agent that does not know the question: it is told as too old', async () => {
    const factory = { getAgentTransport: () => ({ runnerCall: async () => ({ status: 404, body: {} }) }) } as unknown as TransportFactory;
    await expect(agentClaudeConfigDir(factory, { name: 'box' } as never)).rejects.toMatchObject({ status: 409, code: 'agent_outdated' });
  });
});

describe('the folders of a Windows agent', () => {
  const factory = (answer: { configDir: string | null; persisted: string | null }) => ({
    getAgentTransport: () => ({ runnerCall: async () => ({ status: 200, body: answer }) }),
    getTransport: () => ({ files: () => ({ platform: 'win32' }) }),
    hostHomeDir: async () => 'C:\\Users\\u',
    hostProfileFor: () => ({ platform: 'win32', arch: 'x64' }),
  }) as unknown as TransportFactory;
  const agent = { name: 'w', type: 'agent' } as never;

  // Set as a user's or the machine's variable after the agent started: a program started there may still get it.
  it('says what a program would inherit although the agent names nothing', async () => {
    await expect(claudeFolders(factory({ configDir: null, persisted: 'D:\\claude' }), null)(agent))
      .resolves.toMatchObject({ named: null, inherited: 'D:\\claude', asProgram: true });
  });

  it('inherits nothing else when the agent names the folder: that one is given to the program', async () => {
    await expect(claudeFolders(factory({ configDir: 'D:\\claude', persisted: 'D:\\claude' }), null)(agent))
      .resolves.toMatchObject({ named: 'D:\\claude', inherited: null });
  });
});
