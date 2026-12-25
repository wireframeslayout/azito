import { describe, expect, it } from 'vitest';
import type { TransportFactory } from '../servers/transport/TransportFactory';
import { agentClaudeConfigDir } from './claudeFolder';

describe('the configuration folder an agent names', () => {
  // An agent of an earlier release has none of the conversation routes.
  it('is not asked of an agent that does not know the question: it is told as too old', async () => {
    const factory = { getAgentTransport: () => ({ runnerCall: async () => ({ status: 404, body: {} }) }) } as unknown as TransportFactory;
    await expect(agentClaudeConfigDir(factory, { name: 'box' } as never)).rejects.toMatchObject({ status: 409, code: 'agent_outdated' });
  });
});
